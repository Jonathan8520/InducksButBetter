import type { ListOrder } from "../components/StoriesSection";
import { ftsTrigram } from "../lib/text";
import { one, rows } from "../db/client";
import { groupKindCounts, kindSql, type KindCounts, type KindFilter } from "../lib/kinds";
import { characterNames, personNames } from "./names";

export interface PersonRow {
  code: string;
  name: string;
  nationality: string | null;
  official: number | null;
  birthname: string | null;
  born: string | null;
  bornplace: string | null;
  died: string | null;
  diedplace: string | null;
  comment: string | null;
  fake: number | null;
  stories: number | null;
  /** Tout ce qu'il a signé : histoires, couvertures, illustrations… */
  entries: number | null;
  first: string | null;
  last: string | null;
  roles: string | null;
  /** Histoires par année, « 1947:3,1948:12 ». */
  years: string | null;
}

export interface PersonDetail extends PersonRow {
  aliases: string[];
  links: { site: string; url: string }[];
  roleCounts: { role: string; n: number }[];
  topCharacters: { code: string; name: string; total: number }[];
  collaborators: { code: string; name: string; total: number }[];
}

/** Une ligne des classements tout prêts (table ranking). */
export interface Top {
  by: string;
  other: string;
  total: number;
}

export async function personDetail(code: string): Promise<PersonDetail | null> {
  const p = await one<PersonRow>(
    `SELECT code, name, nationality, official, birthname, born, bornplace, died, diedplace,
            comment, fake, stories, entries, first, last, roles, years FROM person WHERE code = ?`,
    [code],
  );
  if (!p) return null;
  const [aliases, links, tops] = await Promise.all([
    rows<{ name: string }>("SELECT name FROM person_alias WHERE code = ?", [code]),
    rows<{ site: string; url: string }>(
      `SELECT COALESCE(s.name, u.site) AS site, u.url FROM person_url u
       LEFT JOIN site s ON s.sitecode = u.site WHERE u.code = ?`,
      [code],
    ),
    rows<Top>(
      `SELECT "by", other, total FROM ranking WHERE scope = 'person' AND code = ? AND what = ? AND "by" IN ('character', 'creator') AND rank <= 12 ORDER BY "by", rank`,
      [code, p.stories ? "stories" : "covers"],
    ),
  ]);
  const chars = tops.filter((t) => t.by === "character");
  const co = tops.filter((t) => t.by === "creator");
  const [charNames, coNames] = await Promise.all([
    characterNames(chars.map((c) => c.other)),
    personNames(co.map((c) => c.other)),
  ]);
  return {
    ...p,
    aliases: aliases.map((a) => a.name).filter((a) => a && a !== p.name && a !== p.code),
    links,
    roleCounts: (p.roles ?? "")
      .split(";")
      .filter((x) => x && !x.startsWith("r:"))
      .map((x) => {
        const [role, n] = x.split(":");
        return { role, n: Number(n) };
      }),
    topCharacters: chars.map((c) => ({ code: c.other, name: charNames.get(c.other) ?? c.other, total: c.total })),
    collaborators: co.map((c) => ({ code: c.other, name: coNames.get(c.other) ?? c.other, total: c.total })),
  };
}

/** Ordre d'une liste d'histoires : les plus publiées, ou par date (les dates inconnues à la fin). */
export const listOrder = (order: ListOrder, pubs = "pubs") =>
  order === "pubs" ? `${pubs} DESC, sid` : `CASE WHEN date = '' THEN 1 ELSE 0 END, date ${order === "date_desc" ? "DESC" : "ASC"}, sid`;

export interface ListPage {
  sids: number[];
  total: number;
}

/** Conditions communes aux histoires d'un auteur : son code et le rôle choisi. */
function personWhere(code: string, role: string | undefined): { where: string[]; params: (string | number)[] } {
  const where = ["code = ?"];
  const params: (string | number)[] = [code];
  if (role === "write") where.push("(roles LIKE '%p%' OR roles LIKE '%w%')");
  else if (role === "draw") where.push("(roles LIKE '%a%' OR roles LIKE '%i%')");
  else if (role && /^[pwair]$/.test(role)) {
    where.push("roles LIKE ?");
    params.push(`%${role}%`);
  }
  // « Tous rôles » : ce qu'il a écrit ou dessiné, pas les histoires qui le citent seulement
  // (rôle « r ») ; c'est aussi ce que comptent la fiche et le graphique par année.
  else where.push("roles GLOB '*[pwai]*'");
  return { where, params };
}

/** Histoires d'un auteur, par date, éventuellement filtrées par rôle et par type. */
export async function personStories(
  code: string,
  opts: { role?: string; order: ListOrder; offset?: number; limit?: number; kind?: KindFilter },
): Promise<ListPage> {
  const { where, params } = personWhere(code, opts.role);
  const kind = kindSql(opts.kind);
  if (kind) where.push(kind);
  const [list, total] = await Promise.all([
    rows<{ sid: number }>(
      `SELECT sid FROM person_story WHERE ${where.join(" AND ")}
       ORDER BY ${listOrder(opts.order)} LIMIT ? OFFSET ?`,
      [...params, opts.limit ?? 30, opts.offset ?? 0],
    ),
    one<{ n: number }>(`SELECT COUNT(*) AS n FROM person_story WHERE ${where.join(" AND ")}`, params),
  ]);
  return { sids: list.map((r) => r.sid), total: total?.n ?? 0 };
}

/** Nombre d'histoires, de couvertures, d'illustrations… d'un auteur, pour le rôle choisi. */
export async function personKindCounts(code: string, role?: string): Promise<KindCounts> {
  const { where, params } = personWhere(code, role);
  return groupKindCounts(
    await rows<{ kind: string | null; n: number }>(
      `SELECT kind, COUNT(*) AS n FROM person_story WHERE ${where.join(" AND ")} GROUP BY kind`,
      params,
    ),
  );
}

export interface PersonListItem {
  code: string;
  name: string;
  nationality: string | null;
  /** Parutions de ses histoires dans le monde : ce qui range la liste. */
  prints: number;
}

const LISTED = "SELECT code, name, nationality, prints FROM person";
const REAL_PERSON = "prints > 0 AND name NOT LIKE '(%' AND name NOT LIKE 'unknown%' AND code NOT IN ('?', '-')";

/** Les auteurs dont on a publié le plus de pages dans le monde, éventuellement d'un seul pays. */
export function topPeople(nationality?: string, limit = 60, offset = 0): Promise<PersonListItem[]> {
  return rows<PersonListItem>(
    `${LISTED} WHERE ${nationality ? "nationality = ? AND " : ""}${REAL_PERSON} AND name NOT LIKE '%Studio%' ORDER BY prints DESC LIMIT ? OFFSET ?`,
    [...(nationality ? [nationality] : []), limit, offset],
  );
}

/** La même liste, pour ceux dont un nom contient ces lettres. */
export async function searchPeople(q: string, nationality?: string, limit = 60): Promise<PersonListItem[]> {
  const match = ftsTrigram(q);
  if (!match) return [];
  return rows<PersonListItem>(
    `${LISTED} WHERE code IN (SELECT key FROM fts_person WHERE fts_person MATCH ?) AND ${nationality ? "nationality = ? AND " : ""}${REAL_PERSON} ORDER BY prints DESC LIMIT ?`,
    [match, ...(nationality ? [nationality] : []), limit],
  );
}

export function nationalities(): Promise<{ code: string; n: number }[]> {
  return rows<{ code: string; n: number }>(
    `SELECT nationality AS code, COUNT(*) AS n FROM person
     WHERE nationality IS NOT NULL AND prints > 0 AND code NOT IN ('?', '-') GROUP BY nationality ORDER BY n DESC`,
  );
}

/**
 * Photos d'auteurs (code → chemin du fichier sur Wikimedia Commons). Quelques centaines de
 * lignes : la table entière tient dans une tranche, lue une fois par visite. Sans la table
 * (base ancienne), aucune photo : les initiales restent.
 */
export async function personPhotos(): Promise<Map<string, string>> {
  try {
    const list = await rows<{ code: string; path: string }>("SELECT code, path FROM person_photo");
    return new Map(list.map((r) => [r.code, r.path]));
  } catch {
    return new Map();
  }
}
