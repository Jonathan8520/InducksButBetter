/**
 * Questions chiffrées (« qui a le plus dessiné Géo Trouvetou ? »). L'assistant dit seulement
 * quoi compter et par quoi ; le calcul est écrit ici, une fois pour toutes. Un chiffre affiché
 * est donc juste, ou il n'y en a pas : une question que ces calculs ne couvrent pas rend null.
 *
 * Les classements d'un seul personnage, auteur ou pays sont tout prêts (table ranking, cf.
 * scripts/build_db.py). Avec plusieurs critères, ils se comptent sur les histoires trouvées.
 */
import { one, rows, type Param } from "../db/client";
import type { CountBy, CountWhat, Plan } from "../lib/plan";
import { countryName } from "../lib/inducks";
import { routes } from "../lib/routes";
import { characterNames, personNames, publicationTitles } from "./names";
import type { PublicationHit } from "./omni";
import { countryList, hits, type SearchFilters } from "./search";

export interface FigureRow {
  label: string;
  n: number;
  to?: string;
}

export interface Figure {
  what: CountWhat;
  by: CountBy | null;
  rows: FigureRow[];
}

const TOP = 20;
interface Line {
  other: string;
  total: number;
}

/** Codes comptés, avec leurs noms et leurs fiches. */
async function named(by: CountBy, lines: Line[]): Promise<FigureRow[]> {
  const codes = lines.map((x) => x.other);
  if (by === "country") return lines.map((x) => ({ label: countryName(x.other), n: x.total, to: routes.country(x.other) }));
  if (by === "character") {
    const names = await characterNames(codes);
    return lines.map((x) => ({ label: names.get(x.other) ?? x.other, n: x.total, to: routes.character(x.other) }));
  }
  if (by === "publication") {
    const names = await publicationTitles(codes);
    return lines.map((x) => ({ label: `${names.get(x.other)?.title ?? x.other} (${countryName(x.other.split("/")[0])})`, n: x.total, to: routes.publication(x.other) }));
  }
  const names = await personNames(codes);
  return lines.map((x) => ({ label: names.get(x.other) ?? x.other, n: x.total, to: routes.creator(x.other) }));
}

/** Les seuls critères posés, hors type : un nom, un pays… C'est ce qui choisit le calcul. */
function shape(f: SearchFilters) {
  const chars = f.characters ?? [];
  const people = f.creators ?? [];
  const inside = countryList(f.publishedIn);
  const extra = Boolean(f.q || f.from || f.to || f.notPublishedIn || f.pagesMin || f.pagesMax);
  const size = chars.length + people.length + inside.length;
  if (extra || size > 1) return null;
  if (chars.length) return { scope: "character", code: chars[0] };
  if (people.length) return { scope: "person", code: people[0].code };
  if (inside.length) return { scope: "country", code: inside[0] };
  return { scope: "all", code: "" };
}

const ready = (scope: string, code: string, what: CountWhat, by: CountBy) =>
  rows<Line>('SELECT other, total FROM ranking WHERE scope = ? AND code = ? AND what = ? AND "by" = ? ORDER BY rank LIMIT ?', [scope, code, what, by, TOP]);

const JOB: Partial<Record<CountBy, string>> = { artist: "role = 'a'", writer: "role IN ('p', 'w')", creator: "role IN ('p', 'w', 'a', 'i')" };

/** Compté sur les histoires qui répondent à tous les critères. */
async function counted(f: SearchFilters, by: CountBy): Promise<Line[] | null> {
  const { withSql, params } = hits(f);
  const own = [...(f.characters ?? []), ...(f.creators ?? []).map((c) => c.code), ...countryList(f.publishedIn)];
  const not = (column: string) => (own.length ? ` AND ${column} NOT IN (${own.map(() => "?").join(", ")})` : "");
  const top = (sql: string, extra: Param[]) => rows<Line>(`${withSql} ${sql} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${TOP}`, [...params, ...extra]);
  if (JOB[by]) return top(`SELECT personcode AS other, COUNT(DISTINCT sid) AS total FROM story_job WHERE ${JOB[by]} AND personcode NOT IN ('?', '-')${not("personcode")} AND sid IN (SELECT sid FROM hits)`, own);
  if (by === "character") return top(`SELECT charactercode AS other, COUNT(*) AS total FROM story_char WHERE sid IN (SELECT sid FROM hits)${not("charactercode")}`, own);
  if (by === "country") return top(`SELECT countrycode AS other, COUNT(*) AS total FROM story_country WHERE sid IN (SELECT sid FROM hits)${not("countrycode")}`, own);
  return null;
}

/** Années pleines, dans l'ordre : une année sans rien se voit. */
const perYear = (list: { year: string; n: number }[], to?: (year: string) => string): FigureRow[] => list.map((x) => ({ label: x.year, n: x.n, to: to?.(x.year) }));

async function issueFigure(by: CountBy | null, f: SearchFilters, pub?: PublicationHit): Promise<FigureRow[] | null> {
  const [country, second] = countryList(f.publishedIn);
  if (second || f.q || f.characters?.length || f.creators?.length || f.notPublishedIn || f.pagesMin || f.pagesMax) return null;
  const where = ["date GLOB '[0-9]*'"];
  const params: Param[] = [];
  if (pub) where.unshift("publicationcode = ?") && params.push(pub.code);
  else if (country) where.unshift("countrycode = ?") && params.push(country);
  if (f.from) where.push("date >= ?") && params.push(f.from);
  if (f.to) where.push("date < ?") && params.push(`${f.to}~`);
  const dated = Boolean(f.from || f.to);
  if (by === null) {
    if (pub && !dated) return [{ label: "", n: pub.issues, to: routes.publication(pub.code) }];
    const sql = dated ? `SELECT COUNT(*) AS n FROM issue WHERE ${where.join(" AND ")}` : `SELECT SUM(issues) AS n FROM country${country ? " WHERE code = ?" : ""}`;
    const found = await one<{ n: number }>(sql, params);
    return found ? [{ label: "", n: found.n ?? 0 }] : null;
  }
  if (by === "year") {
    return perYear(await rows(`SELECT substr(date, 1, 4) AS year, COUNT(*) AS n FROM issue WHERE ${where.join(" AND ")} GROUP BY 1 ORDER BY 1`, params));
  }
  if (pub) return null;
  if (by === "country") {
    return named(by, dated ? await rows<Line>(`SELECT countrycode AS other, COUNT(*) AS total FROM issue WHERE ${where.join(" AND ")} GROUP BY 1 ORDER BY 2 DESC LIMIT ${TOP}`, params) : await rows<Line>(`SELECT code AS other, issues AS total FROM country WHERE issues > 0 ORDER BY issues DESC LIMIT ${TOP}`));
  }
  if (by === "publication" && !dated) {
    return named(by, await rows<Line>(`SELECT code AS other, issues AS total FROM publication ${country ? "WHERE countrycode = ?" : ""} ORDER BY issues DESC LIMIT ${TOP}`, params));
  }
  return null;
}

async function publicationFigure(by: CountBy | null, f: SearchFilters): Promise<FigureRow[] | null> {
  const [country, second] = countryList(f.publishedIn);
  if (second || f.q || f.characters?.length || f.creators?.length || f.notPublishedIn || f.from || f.to) return null;
  if (by === "country" && !country) return named(by, await rows<Line>(`SELECT code AS other, publications AS total FROM country WHERE publications > 0 ORDER BY publications DESC LIMIT ${TOP}`));
  if (by !== null) return null;
  const found = await one<{ n: number }>(`SELECT SUM(publications) AS n FROM country${country ? " WHERE code = ?" : ""}`, country ? [country] : []);
  return found ? [{ label: "", n: found.n ?? 0 }] : null;
}

/** Le chiffre ou le classement demandé, ou null si ces calculs ne le couvrent pas. */
export async function figure(plan: Plan, filters: SearchFilters, pub?: PublicationHit): Promise<Figure | null> {
  const { count: what, by } = plan;
  // « Combien d'histoires dessinées » : le rôle est dans les critères ; le type vient de ce qu'on compte.
  const f: SearchFilters = { ...filters, kinds: what === "covers" ? ["c"] : filters.kinds?.length ? filters.kinds : ["n", "k"], sort: undefined };
  const wrap = (list: FigureRow[] | null): Figure | null => (list?.length ? { what, by, rows: list } : null);
  if (what === "issues") return wrap(await issueFigure(by, f, pub));
  if (pub) return null;
  if (what === "publications") return wrap(await publicationFigure(by, f));
  if (by === null) return null; // la liste d'histoires porte déjà son nombre (ask.ts)
  const usual = what === "covers" || (f.kinds?.length === 2 && f.kinds.includes("n") && f.kinds.includes("k"));
  const one_ = usual ? shape(f) : null;
  // Un rôle demandé pour l'auteur (« dessinées par ») n'est pas dans les classements tout prêts.
  const anyRole = (f.creators ?? []).every((c) => !c.role || c.role === "any");
  if (one_ && anyRole && by !== "year") {
    // Entre auteurs, on ne distingue pas les rôles : « avec qui Cavazzano a-t-il le plus travaillé ? ».
    const kind = one_.scope === "person" && JOB[by] ? "creator" : by === "creator" ? "artist" : by;
    const list = await ready(one_.scope, one_.code, what, kind);
    if (list.length) return wrap(await named(kind, list));
  }
  // Dans un pays : l'année où l'histoire y est arrivée, pas celle de sa création.
  const timeless = usual && by === "year" ? shape({ ...f, from: undefined, to: undefined }) : null;
  if (timeless?.scope === "all" || timeless?.scope === "country") {
    return wrap(
      perYear(
        await rows(`SELECT other AS year, total AS n FROM ranking WHERE scope = ? AND code = ? AND what = ? AND "by" = 'year' AND rank BETWEEN ? AND ? ORDER BY rank`, [
          timeless.scope,
          timeless.code,
          what,
          Number(f.from?.slice(0, 4) ?? 0),
          Number(f.to?.slice(0, 4) ?? 9999),
        ]),
      ),
    );
  }
  if (one_?.scope === "all") return by === "country" && what === "stories" ? wrap(await named(by, await rows<Line>(`SELECT code AS other, stories AS total FROM country ORDER BY stories DESC LIMIT ${TOP}`))) : null;
  if (by === "year") {
    const { withSql, params } = hits(f);
    return wrap(perYear(await rows(`${withSql} SELECT substr(date, 1, 4) AS year, COUNT(*) AS n FROM story_search WHERE sid IN (SELECT sid FROM hits) AND date GLOB '[0-9]*' GROUP BY 1 ORDER BY 1`, params)));
  }
  const list = await counted(f, by);
  return wrap(list && (await named(by, list)));
}
