import { one, placeholders, rows } from "../db/client";
import { groupKindCounts, kindSql, type KindCounts, type KindFilter } from "../lib/kinds";
import { dataLanguages } from "../lib/inducks";
import { ftsTrigram } from "../lib/text";
import { characterNames, personNames } from "./names";
import type { ListOrder } from "../components/StoriesSection";
import { listOrder, type ListPage, type Top } from "./people";

export interface CharacterRow {
  code: string;
  name: string;
  official: number | null;
  onetime: number | null;
  heroonly: number | null;
  comment: string | null;
  stories: number | null;
  /** Toutes ses présences : histoires, couvertures, illustrations… */
  entries: number | null;
  first: string | null;
  last: string | null;
  first_sid: number | null;
  /** Histoires par année, « 1947:3,1948:12 ». */
  years: string | null;
}

export interface CharacterDetail extends CharacterRow {
  localName: string;
  names: { lang: string; name: string; preferred: number; comment: string | null }[];
  aliases: string[];
  universes: { code: string; name: string }[];
  coCharacters: { code: string; name: string; total: number }[];
  creators: { code: string; name: string; total: number }[];
}

export async function characterDetail(code: string): Promise<CharacterDetail | null> {
  const c = await one<CharacterRow>(
    `SELECT code, name, official, onetime, heroonly, comment, stories, entries, first, last, first_sid, years
     FROM character WHERE code = ?`,
    [code],
  );
  if (!c) return null;
  const [lang] = dataLanguages();
  const [names, aliases, universes, tops] = await Promise.all([
    rows<{ lang: string; name: string; preferred: number; comment: string | null }>(
      "SELECT lang, name, preferred, comment FROM character_name WHERE code = ?",
      [code],
    ),
    rows<{ name: string }>("SELECT name FROM character_alias WHERE code = ?", [code]),
    rows<{ code: string; name: string | null }>(
      `SELECT u.universe AS code, (SELECT n.name FROM universe_name n WHERE n.code = u.universe AND n.lang = ?) AS name
       FROM universe_character u WHERE u.code = ?`,
      [lang, code],
    ),
    rows<Top>(
      `SELECT "by", other, total FROM ranking WHERE scope = 'character' AND code = ? AND what = ? AND "by" IN ('character', 'artist') AND rank <= 12 ORDER BY "by", rank`,
      [code, c.stories ? "stories" : "covers"],
    ),
  ]);
  const co = tops.filter((t) => t.by === "character");
  const cr = tops.filter((t) => t.by === "artist");
  const [coNames, crNames] = await Promise.all([
    characterNames(co.map((x) => x.other)),
    personNames(cr.map((x) => x.other)),
  ]);
  const local =
    names.filter((n) => n.lang === lang).sort((a, b) => b.preferred - a.preferred)[0]?.name ?? c.name;
  return {
    ...c,
    localName: local,
    names,
    aliases: aliases.map((a) => a.name),
    // Un univers sans nom dans la langue du visiteur n'est qu'une étiquette de classement.
    universes: universes.flatMap((u) => (u.name ? [{ code: u.code, name: u.name }] : lang === "en" ? [{ code: u.code, name: u.code }] : [])),
    coCharacters: co.map((x) => ({ code: x.other, name: coNames.get(x.other) ?? x.other, total: x.total })),
    creators: cr.map((x) => ({ code: x.other, name: crNames.get(x.other) ?? x.other, total: x.total })),
  };
}

export async function characterStories(
  code: string,
  opts: { order: ListOrder; offset?: number; limit?: number; kind?: KindFilter },
): Promise<ListPage> {
  const sql = kindSql(opts.kind);
  const kind = sql ? ` AND ${sql}` : "";
  const [list, total] = await Promise.all([
    rows<{ sid: number }>(
      `SELECT sid FROM character_story WHERE code = ?${kind}
       ORDER BY ${listOrder(opts.order)} LIMIT ? OFFSET ?`,
      [code, opts.limit ?? 30, opts.offset ?? 0],
    ),
    opts.kind === "all"
      ? one<{ n: number }>("SELECT entries AS n FROM character WHERE code = ?", [code])
      : one<{ n: number }>(`SELECT COUNT(*) AS n FROM character_story WHERE code = ?${kind}`, [code]),
  ]);
  return { sids: list.map((r) => r.sid), total: total?.n ?? 0 };
}

/** Nombre d'histoires, de couvertures, d'illustrations… avec un personnage. */
export async function characterKindCounts(code: string): Promise<KindCounts> {
  return groupKindCounts(
    await rows<{ kind: string | null; n: number }>(
      "SELECT kind, COUNT(*) AS n FROM character_story WHERE code = ? GROUP BY kind",
      [code],
    ),
  );
}

export interface CharacterListItem {
  code: string;
  name: string;
  stories: number;
  first: string | null;
}

const LISTED = `SELECT c.code,
            COALESCE((SELECT l.name FROM character_label l WHERE l.code = c.code AND l.lang = ?), c.name) AS name,
            c.stories, c.first`;

/** Personnages les plus présents (parcourt la petite table des personnages). */
export async function topCharacters(limit = 60, offset = 0): Promise<CharacterListItem[]> {
  const [lang] = dataLanguages();
  return rows<CharacterListItem>(
    `${LISTED}
     FROM (SELECT code, name, stories, first FROM character WHERE stories > 0 AND code <> '--'
           ORDER BY stories DESC LIMIT ? OFFSET ?) c
     ORDER BY c.stories DESC`,
    [lang, limit, offset],
  );
}

/** Ceux dont un nom, dans n'importe quelle langue, contient ces lettres. */
export async function searchCharacters(q: string, limit = 60): Promise<CharacterListItem[]> {
  const match = ftsTrigram(q);
  if (!match) return [];
  const [lang] = dataLanguages();
  return rows<CharacterListItem>(
    `${LISTED} FROM character c WHERE c.code IN (SELECT key FROM fts_character WHERE fts_character MATCH ?)
       AND c.stories > 0 AND c.code <> '--' ORDER BY c.stories DESC LIMIT ?`,
    [lang, match, limit],
  );
}

export interface UniverseRow {
  code: string;
  name: string;
  characters: number;
}

const UNIVERSE = `SELECT u.code, COALESCE((SELECT n.name FROM universe_name n WHERE n.code = u.code AND n.lang = ?),
                             (SELECT n.name FROM universe_name n WHERE n.code = u.code AND n.lang = 'en'),
                             u.code) AS name, u.characters
     FROM universe u`;

/** Les canards ou les souris : le seul tri que tout lecteur fait. Inducks compte 171 univers, dont « misc ». */
const WORLDS = ["Ducks", "Mice"];

export async function worlds(): Promise<UniverseRow[]> {
  const [lang] = dataLanguages();
  const found = await rows<UniverseRow>(`${UNIVERSE} WHERE u.code IN (${placeholders(WORLDS.length)})`, [lang, ...WORLDS]);
  return found.sort((a, b) => WORLDS.indexOf(a.code) - WORLDS.indexOf(b.code));
}

export async function universeDetail(code: string, limit: number) {
  const [lang] = dataLanguages();
  const u = await one<UniverseRow>(`${UNIVERSE} WHERE u.code = ?`, [lang, code]);
  if (!u) return null;
  const members = await rows<{ code: string; stories: number }>(
    "SELECT code, stories FROM universe_character WHERE universe = ? AND stories > 0 ORDER BY stories DESC LIMIT ?",
    [code, limit],
  );
  const names = await characterNames(members.map((m) => m.code));
  return { ...u, members: members.map((m) => ({ code: m.code, stories: m.stories, name: names.get(m.code) ?? m.code })) };
}
