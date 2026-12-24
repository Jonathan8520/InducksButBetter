/**
 * Recherche instantanée (palette de commande) : quelques résultats de chaque sorte, en
 * parallèle, chacun servi par un index dédié pour répondre pendant la frappe.
 */
import { one, placeholders, rows } from "../db/client";
import { dataLanguages } from "../lib/inducks";
import { homeCountry } from "../lib/homeCountry";
import { ftsTrigram, ftsWords, nameKey, norm, packCode } from "../lib/text";
import { storyCards, type StoryCard } from "./stories";

export interface OmniResults {
  stories: StoryCard[];
  issues: { issuecode: string; publicationcode: string; number: string; title: string | null; date: string | null; img: string | null; publicationTitle: string }[];
  people: { code: string; name: string; nationality: string | null; stories: number }[];
  characters: { code: string; name: string; stories: number }[];
  publications: { code: string; title: string; countrycode: string; issues: number; img: string | null }[];
  series: { code: string; name: string; stories: number }[];
}

const empty: OmniResults = { stories: [], issues: [], people: [], characters: [], publications: [], series: [] };

async function storiesByCode(q: string): Promise<number[]> {
  const packed = packCode(q);
  if (packed.length < 2 || !/\d/.test(packed)) return [];
  const r = await rows<{ sid: number }>(
    "SELECT DISTINCT sid FROM story_code WHERE code >= ? AND code < ? LIMIT 6",
    [packed, packed + "￿"],
  );
  return r.map((x) => x.sid);
}

async function storiesByTitle(q: string, limit = 6): Promise<number[]> {
  const match = ftsWords(q, true);
  if (!match) return [];
  const r = await rows<{ sid: number }>(
    `SELECT r.sid FROM (SELECT rowid FROM fts_story WHERE fts_story MATCH ? ORDER BY rowid LIMIT ?) t
     JOIN story_rank r ON r.rank = t.rowid ORDER BY t.rowid`,
    [match, limit],
  );
  return r.map((x) => x.sid);
}

async function people(q: string) {
  const match = ftsTrigram(q);
  if (match) {
    return rows<OmniResults["people"][number]>(
      `SELECT p.code, p.name, p.nationality, p.stories FROM person p
       WHERE p.code IN (SELECT key FROM fts_person WHERE fts_person MATCH ? LIMIT 200)
       ORDER BY p.stories DESC LIMIT 5`,
      [match],
    );
  }
  return rows<OmniResults["people"][number]>(
    "SELECT code, name, nationality, stories FROM person WHERE code = ? COLLATE NOCASE LIMIT 1",
    [q.trim()],
  );
}

async function characters(q: string) {
  const [lang] = dataLanguages();
  const match = ftsTrigram(q);
  const base = `SELECT c.code,
      COALESCE((SELECT l.name FROM character_label l WHERE l.code = c.code AND l.lang = ?), c.name) AS name, c.stories
    FROM character c`;
  if (match) {
    return rows<OmniResults["characters"][number]>(
      `${base} WHERE c.code IN (SELECT key FROM fts_character WHERE fts_character MATCH ? LIMIT 300)
       AND c.stories > 0 ORDER BY c.stories DESC LIMIT 5`,
      [lang, match],
    );
  }
  return rows<OmniResults["characters"][number]>(`${base} WHERE c.code = ? COLLATE NOCASE`, [
    lang,
    q.trim(),
  ]);
}

async function publications(q: string) {
  const match = ftsTrigram(q);
  if (!match) {
    return rows<OmniResults["publications"][number]>(
      "SELECT code, title, countrycode, issues, img FROM publication WHERE code = ? COLLATE NOCASE",
      [q.trim()],
    );
  }
  return rows<OmniResults["publications"][number]>(
    `SELECT code, title, countrycode, issues, img FROM publication
     WHERE code IN (SELECT key FROM fts_publication WHERE fts_publication MATCH ? LIMIT 200)
     ORDER BY issues DESC LIMIT 5`,
    [match],
  );
}

export async function series(q: string) {
  const match = ftsTrigram(q);
  if (!match) return [];
  const [lang] = dataLanguages();
  return rows<OmniResults["series"][number]>(
    `SELECT s.code, COALESCE((SELECT n.name FROM subseries_name n WHERE n.code = s.code AND n.lang = ?
              ORDER BY n.preferred DESC LIMIT 1), s.name, s.code) AS name, s.stories
     FROM subseries s WHERE s.code IN (SELECT key FROM fts_subseries WHERE fts_subseries MATCH ?)
     ORDER BY s.stories DESC LIMIT 4`,
    [lang, match],
  );
}

/**
 * « PM 272 », « fr/PM 272 », « Picsou Magazine 272 » : une publication suivie d'un numéro.
 * La publication est cherchée par code puis par titre ; le numéro par l'index
 * (publication, numéro).
 */
export async function issues(q: string) {
  const m = q.trim().match(/^(.+?)[\s#nº°.]*(\d[\w\-./]*)$/i);
  return m && m[1].trim() ? issuesByName(m[1].trim(), m[2]) : [];
}

export type IssueHit = OmniResults["issues"][number];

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
 * avant de trier perdait les plus grandes.
 */
export async function publicationsByName(name: string, limit = 12): Promise<PublicationHit[]> {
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
  const match = found.length ? null : ftsTrigram(name);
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

export async function omniSearch(input: string): Promise<OmniResults> {
  const q = input.trim();
  if (!q) return empty;
  const [byCode, byTitle, p, c, pubs, s, iss] = await Promise.all([
    storiesByCode(q),
    storiesByTitle(q),
    people(q),
    characters(q),
    publications(q),
    series(q),
    issues(q),
  ]);
  const sids = [...new Set([...byCode, ...byTitle])].slice(0, 8);
  const stories = await storyCards(sids);
  // Une saisie qui ressemble à un code d'histoire fait remonter les correspondances exactes.
  const nq = norm(q);
  stories.sort((a, b) => {
    const ea = packCode(a.storycode) === packCode(q) || norm(a.title) === nq ? 0 : 1;
    const eb = packCode(b.storycode) === packCode(q) || norm(b.title) === nq ? 0 : 1;
    return ea - eb;
  });
  return { stories, issues: iss, people: p, characters: c, publications: pubs, series: s };
}

/** Correspondance exacte d'un code d'histoire (« W OS 386-02 », « wos386-02 »). */
export async function exactStoryCode(q: string): Promise<string | null> {
  const r = await one<{ storycode: string }>(
    `SELECT s.storycode FROM story_code c JOIN story s ON s.sid = c.sid WHERE c.code = ? LIMIT 1`,
    [packCode(q)],
  );
  return r?.storycode ?? null;
}

/** Suggestions pour les filtres (personnages, auteurs) de la recherche avancée. */
export async function suggestPeople(q: string) {
  return people(q);
}
export async function suggestCharacters(q: string) {
  return characters(q);
}
export async function suggestCountries(q: string) {
  const r = await rows<{ code: string; name: string; issues: number }>(
    "SELECT code, name, issues FROM country WHERE publications > 0 ORDER BY issues DESC",
  );
  const nq = norm(q);
  return r.filter((c) => !nq || norm(c.name).includes(nq) || c.code === nq);
}
