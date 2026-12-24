/**
 * Recherche d'histoires multicritère.
 *
 * Chaque critère sélectif (mots du titre, personnage, auteur, pays de parution)
 * produit un ensemble d'identifiants lu dans une table regroupée sur ce critère ; la base
 * en fait l'intersection, puis filtre et trie sur `story_search`, une table étroite où une
 * page de 4 Ko contient une centaine d'histoires. Sans critère sélectif, la recherche
 * parcourt directement l'index de dates.
 *
 * Avec un auteur ou un personnage, sa propre liste porte déjà la date, le type et le nombre de
 * parutions, d'un seul tenant : elle remplace `story_search`, où ses histoires sont éparpillées
 * (3 tranches à lire au lieu de 35 pour Cavazzano). Seul le nombre de pages n'y est pas.
 */
import { one, rows, type Param } from "../db/client";
import { ftsWords } from "../lib/text";

export type SortKey = "date_asc" | "date_desc" | "pubs" | "pages";

/** Ce que le site appelle « histoires » : les histoires et les strips de journaux. */
export const STORY_KINDS = ["n", "k"];

export interface PersonFilter {
  code: string;
  role?: "any" | "write" | "draw";
}

export interface SearchFilters {
  q?: string;
  inDescriptions?: boolean;
  kinds?: string[];
  from?: string;
  to?: string;
  characters?: string[];
  creators?: PersonFilter[];
  /** Un code de pays, ou plusieurs séparés par des virgules : publiée dans tous (ou dans aucun). */
  publishedIn?: string;
  notPublishedIn?: string;
  pagesMin?: number;
  pagesMax?: number;
  sort?: SortKey;
}

export interface SearchPage {
  sids: number[];
  total: number;
  capped: boolean;
}

const COUNT_CAP = 20000;
const NEVER_IN = "NOT EXISTS (SELECT 1 FROM story_country x WHERE x.countrycode = ? AND x.sid = s.sid)";

export const countryList = (codes: string | undefined): string[] => (codes ?? "").split(",").filter(Boolean);

export function build(f: SearchFilters) {
  const ctes: string[] = [];
  const sources: string[] = [];
  const params: Param[] = [];

  const words = f.q ? ftsWords(f.q, false) : null;
  if (words) {
    if (f.inDescriptions) {
      ctes.push(`c_text AS (
        SELECT r.sid FROM fts_story t JOIN story_rank r ON r.rank = t.rowid WHERE fts_story MATCH ?
        UNION SELECT r.sid FROM fts_desc t JOIN story_rank r ON r.rank = t.rowid WHERE fts_desc MATCH ?)`);
      params.push(words, words);
    } else {
      ctes.push(`c_text AS (
        SELECT r.sid FROM fts_story t JOIN story_rank r ON r.rank = t.rowid WHERE fts_story MATCH ?)`);
      params.push(words);
    }
    sources.push("c_text");
  }

  // La table où lire et trier : la liste du premier auteur, sinon du premier personnage.
  const paged = Boolean(f.pagesMin || f.pagesMax || f.sort === "pages");
  const lead = paged ? null : f.creators?.length ? "person_story" : f.characters?.length ? "character_story" : null;
  const where: string[] = [];
  const whereParams: Param[] = [];

  (f.characters ?? []).forEach((code, i) => {
    if (lead === "character_story" && i === 0) {
      where.push("s.code = ?");
      whereParams.push(code);
      return;
    }
    ctes.push(`c_char${i} AS (SELECT sid FROM character_story WHERE code = ?)`);
    params.push(code);
    sources.push(`c_char${i}`);
  });

  (f.creators ?? []).forEach((p, i) => {
    // « Tous rôles » exclut les simples mentions (rôle « r »), comme les compteurs des fiches.
    let roleSql = " AND roles GLOB '*[pwai]*'";
    if (p.role === "write") roleSql = " AND (roles LIKE '%p%' OR roles LIKE '%w%')";
    if (p.role === "draw") roleSql = " AND (roles LIKE '%a%' OR roles LIKE '%i%')";
    if (lead === "person_story" && i === 0) {
      where.push(`s.code = ?${roleSql.replace(/\broles\b/g, "s.roles")}`);
      whereParams.push(p.code);
      return;
    }
    ctes.push(`c_person${i} AS (SELECT sid FROM person_story WHERE code = ?${roleSql})`);
    params.push(p.code);
    sources.push(`c_person${i}`);
  });

  countryList(f.publishedIn).forEach((code, i) => {
    ctes.push(`c_country${i} AS (SELECT sid FROM story_country WHERE countrycode = ?)`);
    params.push(code);
    sources.push(`c_country${i}`);
  });

  if (sources.length) {
    ctes.push(`cand AS (${sources.map((s) => `SELECT sid FROM ${s}`).join(" INTERSECT ")})`);
    where.push("s.sid IN (SELECT sid FROM cand)");
  }
  if (f.kinds?.length) {
    where.push(`s.kind IN (${f.kinds.map(() => "?").join(", ")})`);
    whereParams.push(...f.kinds);
  }
  if (f.from) {
    where.push("s.date >= ?");
    whereParams.push(f.from);
  }
  if (f.to) {
    where.push("s.date < ?");
    whereParams.push(`${f.to}~`);
  }
  if (f.pagesMin) {
    where.push("s.pages >= ?");
    whereParams.push(f.pagesMin);
  }
  if (f.pagesMax) {
    where.push("s.pages > 0 AND s.pages <= ?"); // -1 : nombre de pages inconnu
    whereParams.push(f.pagesMax);
  }
  for (const code of countryList(f.notPublishedIn)) {
    where.push(NEVER_IN);
    whereParams.push(code);
  }
  // Les plus publiées d'abord : ce sont celles que l'on cherche.
  const sort = f.sort ?? "pubs";
  // Les dates inconnues (« ? ») vont à la fin. Sans critère sélectif, la liste entière se lit dans
  // l'index des dates : elles en sont alors écartées, pour ne pas trier toute la base.
  const narrowed = sources.length > 0 || lead !== null;
  if (sort === "date_desc" && !narrowed) where.push("s.date < ':'");
  const order = {
    pubs: "s.pubs DESC, s.sid",
    date_asc: "CASE WHEN s.date IS NULL OR s.date = '' THEN 1 ELSE 0 END, s.date, s.sid",
    date_desc: narrowed ? "CASE WHEN s.date < ':' AND s.date <> '' THEN 0 ELSE 1 END, s.date DESC, s.sid" : "s.date DESC, s.sid",
    pages: "s.pages DESC, s.sid",
  }[sort];

  const withSql = ctes.length ? `WITH ${ctes.join(",\n")}\n` : "";
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  return { withSql, from: `${lead ?? "story_search"} s`, whereSql, order, params: [...params, ...whereParams] };
}

/** Les histoires qui répondent aux critères, en table `hits(sid)` à réutiliser dans une requête. */
export function hits(f: SearchFilters): { withSql: string; params: Param[] } {
  const { withSql, from, whereSql, params } = build(f);
  return { withSql: `${withSql ? `${withSql.trimEnd()},` : "WITH"} hits AS (SELECT s.sid FROM ${from} ${whereSql})`, params };
}

export function hasCriteria(f: SearchFilters): boolean {
  return Boolean(
    f.q?.trim() ||
      f.kinds?.length ||
      f.from ||
      f.to ||
      f.characters?.length ||
      f.creators?.length ||
      f.publishedIn ||
      f.notPublishedIn ||
      f.pagesMin ||
      f.pagesMax,
  );
}

/** Parmi ces histoires, celles qui respectent pays, type et pages. Rien à lire si rien n'est demandé. */
export async function keepMatching(sids: number[], f: Pick<SearchFilters, "kinds" | "publishedIn" | "notPublishedIn" | "pagesMin" | "pagesMax">): Promise<number[]> {
  const where: string[] = [];
  const params: Param[] = [];
  for (const code of countryList(f.publishedIn)) {
    where.push(NEVER_IN.replace("NOT ", ""));
    params.push(code);
  }
  for (const code of countryList(f.notPublishedIn)) {
    where.push(NEVER_IN);
    params.push(code);
  }
  if (f.pagesMin) where.push("s.pages >= ?") && params.push(f.pagesMin);
  if (f.pagesMax) where.push("s.pages > 0 AND s.pages <= ?") && params.push(f.pagesMax);
  if (f.kinds?.length === 1) where.push("s.kind = ?") && params.push(f.kinds[0]);
  if (!where.length || !sids.length) return sids;
  const ok = await rows<{ sid: number }>(
    `SELECT s.sid FROM story_search s WHERE s.sid IN (${sids.map(() => "?").join(", ")}) AND ${where.join(" AND ")}`,
    [...sids, ...params],
  );
  const kept = new Set(ok.map((x) => x.sid));
  return sids.filter((sid) => kept.has(sid));
}

export async function searchStories(f: SearchFilters, offset: number, limit: number): Promise<SearchPage> {
  const { withSql, from, whereSql, order, params } = build(f);
  const [page, count] = await Promise.all([
    rows<{ sid: number }>(
      `${withSql}SELECT s.sid FROM ${from} ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ),
    one<{ n: number }>(
      `${withSql}SELECT COUNT(*) AS n FROM (SELECT 1 FROM ${from} ${whereSql} LIMIT ${COUNT_CAP + 1})`,
      params,
    ),
  ]);
  const n = count?.n ?? 0;
  return { sids: page.map((r) => r.sid), total: Math.min(n, COUNT_CAP), capped: n > COUNT_CAP };
}
