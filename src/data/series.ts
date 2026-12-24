import { one, rows } from "../db/client";
import { groupKindCounts, kindSql, type KindCounts, type KindFilter } from "../lib/kinds";
import { dataLanguages } from "../lib/inducks";
import { nameKey } from "../lib/text";
import type { ListOrder } from "../components/StoriesSection";
import { listOrder, type ListPage } from "./people";

export interface SeriesRow {
  code: string;
  name: string;
  official: number | null;
  comment: string | null;
  stories: number;
  first: string | null;
  last: string | null;
  img: string | null;
}

const COLUMNS = (lang: string) => `s.code,
  COALESCE((SELECT n.name FROM subseries_name n WHERE n.code = s.code AND n.lang = '${lang.replace(/'/g, "")}'
            ORDER BY n.preferred DESC LIMIT 1), s.name, s.code) AS name,
  s.official, s.comment, s.stories, s.first, s.last, s.img`;

export async function seriesDetail(code: string) {
  const [lang] = dataLanguages();
  const s = await one<SeriesRow>(`SELECT ${COLUMNS(lang)} FROM subseries s WHERE s.code = ?`, [code]);
  if (!s) return null;
  const names = await rows<{ lang: string; name: string }>(
    "SELECT lang, name FROM subseries_name WHERE code = ?",
    [code],
  );
  return { ...s, names };
}

export async function seriesStories(
  code: string,
  opts: { order: ListOrder; offset?: number; limit?: number; kind?: KindFilter },
): Promise<ListPage> {
  const sql = kindSql(opts.kind);
  const kind = sql ? ` AND ${sql}` : "";
  const [list, total] = await Promise.all([
    rows<{ sid: number }>(
      `SELECT sid FROM subseries_story WHERE code = ?${kind}
       ORDER BY ${listOrder(opts.order, "(SELECT pubs FROM story_search s WHERE s.sid = subseries_story.sid)")} LIMIT ? OFFSET ?`,
      [code, opts.limit ?? 30, opts.offset ?? 0],
    ),
    one<{ n: number }>(`SELECT COUNT(*) AS n FROM subseries_story WHERE code = ?${kind}`, [code]),
  ]);
  return { sids: list.map((r) => r.sid), total: total?.n ?? 0 };
}

/** Nombre d'histoires, de couvertures, d'illustrations… d'une série. */
export async function seriesKindCounts(code: string): Promise<KindCounts> {
  return groupKindCounts(
    await rows<{ kind: string | null; n: number }>(
      "SELECT kind, COUNT(*) AS n FROM subseries_story WHERE code = ? GROUP BY kind",
      [code],
    ),
  );
}

export interface SagaRow {
  code: string;
  name: string;
  total: number;
  img: string | null;
}

let names: { lang: string; list: Promise<(SagaRow & { key: string })[]> } | null = null;

/** Les sagas dont le nom contient ces mots. La liste d'une langue tient en une lecture, gardée ensuite. */
export async function sagasNamed(q: string, limit: number): Promise<SagaRow[]> {
  const key = nameKey(q);
  const [lang] = dataLanguages();
  if (key.length < 3) return [];
  if (names?.lang !== lang) names = { lang, list: sagas(2000).then((all) => all.map((s) => ({ ...s, key: nameKey(s.name) }))) };
  const { list } = names;
  list.catch(() => (names = null));
  return (await list).filter((s) => s.key.includes(key)).sort((a, b) => Number(b.key.startsWith(key)) - Number(a.key.startsWith(key))).slice(0, limit);
}

/** Les sagas parues chez le visiteur, les plus longues d'abord. */
export function sagas(limit: number): Promise<SagaRow[]> {
  const [lang] = dataLanguages();
  return rows<SagaRow>("SELECT code, name, total, img FROM saga WHERE lang = ? ORDER BY total DESC, name LIMIT ?", [lang, limit]);
}
