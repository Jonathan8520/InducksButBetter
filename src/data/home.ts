import { manifest, one, rows } from "../db/client";
import { dataLanguages } from "../lib/inducks";
import type { IssueTile } from "./issues";

export interface Stats {
  stories: number;
  strips: number;
  covers: number;
  issues: number;
  publications: number;
  creators: number;
  characters: number;
  countries: number;
  entries: number;
  maxsid: number;
}

export interface DbInfo {
  stats: Stats;
  built: string | null;
  dump: string | null;
  version: string;
  totalBytes: number;
}

export async function dbInfo(): Promise<DbInfo> {
  const m = await manifest();
  const meta = await rows<{ key: string; value: string }>("SELECT key, value FROM meta");
  const map = new Map(meta.map((r) => [r.key, r.value]));
  return {
    stats: JSON.parse(map.get("stats") ?? "{}"),
    built: map.get("built") ?? m.built ?? null,
    dump: map.get("dump") ?? m.dump ?? null,
    version: m.version,
    totalBytes: m.totalBytes,
  };
}

/** Un numéro d'autrefois, et l'âge qu'il a ce mois-ci. */
export type OldIssue = IssueTile & { age: number };

/** Ce qu'on trouvait en kiosque le même mois, il y a vingt, trente, quarante et cinquante ans. */
export function newsstand(country: string, day = today()): Promise<OldIssue[]> {
  return rows<OldIssue>(
    `SELECT age, issuecode, publicationcode, number, title, date, img, ptitle AS publicationTitle
     FROM newsstand WHERE countrycode = ? AND month = ? ORDER BY age, n`,
    [country, day.slice(0, 7)],
  );
}

/** Jour local au format AAAA-MM-JJ : l'histoire du jour change à minuit chez le visiteur. */
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Histoire du jour : une vraie histoire, parue chez le visiteur et résumée dans sa langue
 * (table story_pick). Le tirage dépend de la date seule : le même jour, tout le monde voit la même.
 */
export async function storyOfTheDay(day = today()): Promise<string | null> {
  let h = 2166136261;
  for (const ch of day) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const [lang] = dataLanguages();
  const r = await one<{ storycode: string }>(
    "SELECT storycode FROM story_pick WHERE lang = ?1 AND n = ?2 % (SELECT MAX(n) FROM story_pick WHERE lang = ?1) + 1",
    [lang, Math.abs(h)],
  );
  return r?.storycode ?? null;
}
