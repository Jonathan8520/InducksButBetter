/**
 * Suggestions pendant la frappe, et reconnaissance d'un nom de publication, d'un numéro ou d'un
 * code. Tout est pensé pour coûter une ou deux lectures par lettre tapée : des listes triées par
 * nom, pas des recherches dans les index de texte.
 */
import { one, placeholders, rows } from "../db/client";
import { dataLanguages } from "../lib/inducks";
import { homeCountry } from "../lib/homeCountry";
import { ftsTrigram, ftsWords, nameKey, packCode } from "../lib/text";
import { characterNames } from "./names";
import { sagasNamed } from "./series";
import { storyCards } from "./stories";

/** Inducks range aussi des fiches comme « (no one) » ou « unknown / Mexican studio ». */
export const REAL_NAME = "name NOT LIKE '(%' AND name NOT LIKE 'unknown%'";
/** Les duos que la base range sous deux fiches : « Tic et Tac », ce sont Tic, et Tac. */
const DUO_CODE = "CD";

export interface NameHit {
  code: string;
  name: string;
  stories: number;
}

/**
 * Personnages et auteurs dont un nom, dans n'importe quelle langue, commence par la saisie, les
 * plus présents d'abord. La table est triée par nom : un seul endroit à lire.
 */
export async function namesStarting(q: string, kind: "c" | "p" | null, limit = 6): Promise<(NameHit & { kind: "c" | "p" })[]> {
  const key = nameKey(q);
  if (key.length < 2) return [];
  const found = await rows<NameHit & { kind: "c" | "p" }>(
    `SELECT code, kind, name, MAX(stories) AS stories FROM name_index
     WHERE norm >= ? AND norm < ? AND code <> '${DUO_CODE}' AND ${REAL_NAME}${kind ? " AND kind = ?" : ""}
     GROUP BY kind, code ORDER BY MAX(weight) DESC LIMIT ${limit}`,
    [key, `${key}\uffff`, ...(kind ? [kind] : [])],
  );
  const local = await characterNames(found.filter((x) => x.kind === "c").map((x) => x.code));
  return found.map((x) => (x.kind === "c" ? { ...x, name: local.get(x.code) ?? x.name } : x));
}

/** Pour les champs « Personnage » et « Auteur ». */
export const suggestPeople = (q: string) => namesStarting(q, "p");
export const suggestCharacters = (q: string) => namesStarting(q, "c");

export interface Suggestion {
  kind: "character" | "creator" | "publication" | "issue" | "story" | "series";
  code: string;
  label: string;
  /** Publication d'un numéro, pour son adresse. */
  publicationcode?: string;
  stories?: number;
  issues?: number;
  date?: string | null;
  img?: string | null;
  /** Type d'une œuvre : une couverture n'est pas une histoire. */
  what?: string | null;
}

/** Ce que la saisie désigne peut-être : les fiches, avant la question. */
export async function suggest(input: string): Promise<Suggestion[]> {
  const q = input.trim();
  const words = q.split(/\s+/).length;
  if (q.length < 2 || words > 6) return [];
  const [names, pubs, numbers, sids, cycles] = await Promise.all([
    namesStarting(q, null, 5),
    publicationsByName(q, 3),
    /\d/.test(q) ? issues(q) : [],
    q.length >= 3 ? storySids(q) : [],
    sagasNamed(q, 2),
  ]);
  const people: Suggestion[] = names.map((x) => ({ kind: x.kind === "c" ? "character" : "creator", code: x.code, label: x.name, stories: x.stories }));
  const key = nameKey(q);
  // Celles dont le titre affiché porte le mot passent avant celles qu'un titre étranger a trouvées.
  const says = (s: string | null) => nameKey(s ?? "").includes(key);
  const cards = (await storyCards(sids)).sort((a, b) => Number(says(b.title) || says(b.original)) - Number(says(a.title) || says(a.original))).slice(0, 4);
  const titles: Suggestion[] = pubs.map((p) => ({ kind: "publication", code: p.code, label: p.title, issues: p.issues }));
  const exact = titles.filter((p) => nameKey(p.label).startsWith(key));
  return [
    ...numbers.slice(0, 4).map((i): Suggestion => ({ kind: "issue", code: i.issuecode, publicationcode: i.publicationcode, label: `${i.publicationTitle} ${i.number}`, date: i.date, img: i.img })),
    ...people,
    ...(exact.length ? exact : people.length ? [] : titles),
    ...cycles.map((s): Suggestion => ({ kind: "series", code: s.code, label: s.name, stories: s.total, img: s.img })),
    ...cards.map((c): Suggestion => ({ kind: "story", code: c.storycode, label: c.title || c.storycode, date: c.date, img: c.img, what: c.kind })),
  ].slice(0, 9);
}

/** Histoires dont le code, ou un titre dans n'importe quelle langue, commence ainsi. */
async function storySids(q: string): Promise<number[]> {
  const packed = packCode(q);
  const match = ftsWords(q, true);
  const [byCode, byTitle] = await Promise.all([
    packed.length >= 4 && /\d/.test(packed) ? rows<{ sid: number }>("SELECT DISTINCT sid FROM story_code WHERE code >= ? AND code < ? LIMIT 4", [packed, `${packed}\uffff`]) : [],
    match
      ? rows<{ sid: number }>(
          `SELECT r.sid FROM (SELECT rowid FROM fts_story WHERE fts_story MATCH ? ORDER BY rowid LIMIT 6) t
           JOIN story_rank r ON r.rank = t.rowid ORDER BY t.rowid`,
          [match],
        )
      : [],
  ]);
  return [...new Set([...byCode, ...byTitle].map((x) => x.sid))];
}

export interface SeriesHit {
  code: string;
  name: string;
  stories: number;
}

export async function series(q: string) {
  const match = ftsTrigram(q);
  if (!match) return [];
  const [lang] = dataLanguages();
  return rows<SeriesHit>(
    `SELECT s.code, COALESCE((SELECT n.name FROM subseries_name n WHERE n.code = s.code AND n.lang = ?
              ORDER BY n.preferred DESC LIMIT 1), s.name, s.code) AS name, s.stories
     FROM subseries s WHERE s.code IN (SELECT key FROM fts_subseries WHERE fts_subseries MATCH ?)
     ORDER BY s.entries DESC LIMIT 4`,
    [lang, match],
  );
}

/** « Picsou Magazine n° 272 » : le nom, et le numéro. */
export function splitNumber(q: string): { name: string; number: string } | null {
  const m = q.trim().match(/^(.+?)[\s#nº°.]*(\d[\w\-./]*)$/i);
  return m && m[1].trim() ? { name: m[1].trim(), number: m[2] } : null;
}

/** Le même titre de magazine, à l'article près (« Le Journal de Mickey »), et sans sa parenthèse si `loose` (« Topolino (libretto) »). */
export function sameTitle(title: string, typed: string, loose = true): boolean {
  const key = (x: string) => nameKey(loose ? x.replace(/\([^)]*\)/g, " ") : x).replace(/^(?:le|la|les|l|the|der|die|das|il|lo|el|los|las|o|os|de|het) /, "");
  return key(title) === key(typed);
}

/**
 * « PM 272 », « fr/PM 272 », « Picsou Magazine 272 » : une publication suivie d'un numéro.
 * La publication est cherchée par code puis par titre ; le numéro par l'index
 * (publication, numéro).
 */
export async function issues(q: string) {
  const found = splitNumber(q);
  return found ? issuesByName(found.name, found.number) : [];
}

export interface IssueHit {
  issuecode: string;
  publicationcode: string;
  number: string;
  title: string | null;
  date: string | null;
  img: string | null;
  publicationTitle: string;
}

export interface PublicationHit {
  code: string;
  title: string;
  issues: number;
}

/** Toutes les publications, code et titre : deux ou trois tranches, moins qu'une recherche dans l'index. */
let labels: Promise<(PublicationHit & { key: string })[]> | null = null;
function publicationLabels() {
  labels ??= rows<PublicationHit>("SELECT code, title, issues FROM publication_label").then((list) => list.map((p) => ({ ...p, key: nameKey(p.title ?? "") })));
  labels.catch(() => (labels = null));
  return labels;
}

/**
 * Les publications d'un nom ou d'un code (« Picsou Magazine », « PM », « fr/PM »), la plus
 * probable d'abord : titre exact, puis pays du visiteur, puis nombre de numéros. Le tri se fait
 * ici sur toute la liste : 353 publications contiennent « Donald Duck », et en couper la moitié
 * avant de trier perdait les plus grandes. `elsewhere` : chercher aussi ses anciens noms (0,5 Mo).
 */
export async function publicationsByName(name: string, limit = 12, elsewhere = true): Promise<PublicationHit[]> {
  const all = await publicationLabels();
  const code = name.trim().toLowerCase();
  if (/^[a-z]{2}\/\S+$/.test(code)) return all.filter((p) => p.code.toLowerCase() === code);
  const want = nameKey(name);
  if (!want) return [];
  const home = `${homeCountry()}/`;
  const rank = (p: PublicationHit & { key: string }) => {
    const exact = p.key === want || p.code.slice(3).toLowerCase() === code;
    return (exact ? 0 : p.key.startsWith(want) ? 2 : 4) + (p.code.startsWith(home) ? 0 : 1);
  };
  let found = all.filter((p) => p.key.includes(want) || p.code.slice(3).toLowerCase() === code);
  // Un autre nom de la publication (« Kalle Anka & C:o » a changé de titre) : dans l'index.
  const match = found.length || !elsewhere ? null : ftsTrigram(name);
  if (match) {
    const keys = new Set((await rows<{ key: string }>("SELECT key FROM fts_publication WHERE fts_publication MATCH ?", [match])).map((x) => x.key));
    found = all.filter((p) => keys.has(p.code));
  }
  return found.sort((x, y) => rank(x) - rank(y) || y.issues - x.issues).slice(0, limit);
}

const ISSUE = `SELECT i.issuecode, i.publicationcode, i.number, i.title, i.date, i.img, p.title AS publicationTitle
     FROM issue i JOIN publication_label p ON p.code = i.publicationcode`;

/**
 * Un numéro d'après le nom (ou le code) de sa publication. Avec une année, « 12 de 1965 »
 * trouve aussi « 1965-12 », et un numéro 12 d'une autre année ne passe que faute de mieux.
 */
export async function issuesByName(name: string, number: string, year?: number | null): Promise<IssueHit[]> {
  const pubs = await publicationsByName(name);
  if (!pubs.length) return [];
  const numbers = year && /^\d{1,3}$/.test(number) ? [number, `${year}-${number.padStart(2, "0")}`, `${year}-${number}`] : [number];
  const found = await rows<IssueHit>(
    `${ISSUE} WHERE i.publicationcode IN (${placeholders(pubs.length)}) AND i.number IN (${placeholders(numbers.length)}) LIMIT 60`,
    [...pubs.map((p) => p.code), ...numbers],
  );
  // « 574 » est paru en deux éditions, 574A et 574B.
  if (!found.length && /^\d+$/.test(number)) {
    const near = await rows<IssueHit>(
      `${ISSUE} WHERE i.publicationcode IN (${placeholders(pubs.length)}) AND i.number > ? AND i.number < ? LIMIT 60`,
      [...pubs.map((p) => p.code), number, `${number}~`],
    );
    found.push(...near.filter((x) => /^\d+\s?[A-Za-z]$/.test(x.number)));
  }
  const place = (x: IssueHit) => pubs.findIndex((p) => p.code === x.publicationcode);
  found.sort((a, b) => place(a) - place(b));
  const sameYear = year ? found.filter((x) => issueYear(x) === year) : [];
  return (sameYear.length ? sameYear : found).slice(0, 6);
}

export const issueYear = (x: IssueHit) => Number((x.date || x.number).slice(0, 4)) || null;

/** Les derniers numéros d'une publication, ou ceux d'une année. */
export async function issuesOf(code: string, year: number | null, limit = 11): Promise<IssueHit[]> {
  return rows<IssueHit>(
    `${ISSUE} WHERE i.publicationcode = ? AND i.date ${year ? "LIKE ?" : "GLOB '[0-9]*' AND i.date <= ?"} ORDER BY i.date ${year ? "ASC" : "DESC"}, i.number DESC LIMIT ${limit}`,
    [code, year ? `${year}%` : new Date().toISOString().slice(0, 10)],
  );
}

/** Correspondance exacte d'un code d'histoire (« W OS 386-02 », « wos386-02 »). */
export async function exactStoryCode(q: string): Promise<string | null> {
  const r = await one<{ storycode: string }>(
    `SELECT s.storycode FROM story_code c JOIN story s ON s.sid = c.sid WHERE c.code = ? LIMIT 1`,
    [packCode(q)],
  );
  return r?.storycode ?? null;
}
