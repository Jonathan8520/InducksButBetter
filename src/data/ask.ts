/**
 * « Demander » : une question en langage courant devient une recherche.
 *
 * L'assistant ne lit pas la base et n'écrit pas les codes : il range la question dans une
 * fiche de critères (functions/_lib/askPrompt.ts). Tout le reste se passe ici, sur la vraie
 * base : retrouver les noms, chercher dans les résumés, vérifier les titres devinés. Une
 * histoire affichée existe donc toujours, et le visiteur voit et corrige les critères.
 */
import { placeholders, rows } from "../db/client";
import { ask, extractJson } from "../lib/ai";
import { ftsTrigram, ftsWords, norm } from "../lib/text";
import { issuesByName, type IssueHit } from "./omni";
import { hasCriteria, searchStories, type SearchFilters, type SortKey } from "./search";

export interface Plan {
  kind: "stories" | "issue" | "stats";
  characters: string[];
  creators: { name: string; role: "any" | "write" | "draw" }[];
  title: string | null;
  /** Mots d'un résumé probable, en anglais puis en français (les deux langues les mieux fournies). */
  plot: string[];
  types: string[];
  from: number | null;
  to: number | null;
  in: string | null;
  notIn: string | null;
  pagesMin: number | null;
  pagesMax: number | null;
  sort: SortKey | null;
  publication: string | null;
  number: string | null;
}

/** « Histoires » comprend les strips de journaux ; « strips » ne veut dire qu'eux. */
const KIND_CODES: Record<string, string[]> = {
  story: ["n", "k"],
  strip: ["k"],
  cover: ["c"],
  illustration: ["i"],
  article: ["a"],
  game: ["g"],
  text: ["t"],
};
const SORTS: Record<string, SortKey> = {
  oldest: "date_asc",
  newest: "date_desc",
  most_printed: "pubs",
  longest: "pages",
};

/** Réponse du modèle -> fiche sûre : chaque champ est vérifié, l'inattendu est ignoré. */
export function readPlan(raw: Record<string, unknown>): Plan {
  const list = (v: unknown) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
  const strings = (v: unknown, max: number) =>
    list(v)
      .filter((x): x is string => typeof x === "string" && !!x.trim())
      .map((x) => x.trim().slice(0, 80))
      .slice(0, max);
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 120) : typeof v === "number" ? String(v) : null);
  const int = (v: unknown, min: number, max: number) => {
    const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
    return Number.isInteger(n) && n >= min && n <= max ? n : null;
  };
  const country = (v: unknown) => {
    const c = text(v)?.toLowerCase() ?? "";
    const code = c === "uk" ? "gb" : c;
    return /^[a-z]{2}$/.test(code) ? code : null;
  };
  const creators: Plan["creators"] = list(raw.creators)
    .map((c) => (typeof c === "string" ? { name: c, role: "any" } : (c as { name?: unknown; role?: unknown } | null)))
    .filter((c): c is { name: string; role?: unknown } => !!c && typeof c.name === "string" && !!c.name.trim())
    .slice(0, 4)
    .map((c) => ({ name: c.name.trim().slice(0, 80), role: c.role === "write" || c.role === "draw" ? c.role : "any" }));
  let from = int(raw.from, 1900, 2100);
  let to = int(raw.to, 1900, 2100);
  if (from && to && from > to) [from, to] = [to, from];
  // « Les plus publiées » est une liste d'histoires triée, pas une statistique.
  const kind = raw.kind === "issue" || (raw.kind === "stats" && !raw.sort) ? raw.kind : "stories";
  return {
    kind,
    characters: strings(raw.characters, 5),
    creators,
    title: text(raw.title),
    plot: [...strings(raw.plot, 10), ...strings(raw.plot_fr, 10)],
    types: [...new Set(strings(raw.types, 7).flatMap((x) => KIND_CODES[x.toLowerCase()] ?? []))],
    from,
    to,
    in: country(raw.in),
    notIn: country(raw.not_in),
    pagesMin: int(raw.min_pages, 1, 999),
    pagesMax: int(raw.max_pages, 1, 999),
    sort: SORTS[String(raw.sort ?? "")] ?? null,
    publication: text(raw.publication),
    number: text(raw.number),
  };
}

// --- Noms -> codes ------------------------------------------------------------------------

interface Named {
  code: string;
  name: string;
  stories: number;
}

const ARTICLES = /^(?:le|la|les|l'|the|der|die|das|il|lo|gli|el|los|las|o|os|de|het|den|oncle|uncle|onkel|zio|tio|oom)\s+/i;

/** Le nom exact d'abord, puis celui qui commence pareil, puis le plus présent dans la base. */
async function bestMatch(table: "person" | "character", name: string): Promise<Named | null> {
  const fts = table === "person" ? "fts_person" : "fts_character";
  const stripped = name.replace(/^l['’]/i, "").replace(ARTICLES, "");
  for (const q of [...new Set([name, stripped])]) {
    const match = ftsTrigram(q);
    if (!match) continue;
    const found = await rows<Named & { names: string }>(
      `SELECT t.code, t.name, t.stories, f.text AS names FROM ${fts} f JOIN ${table} t ON t.code = f.key
       WHERE ${fts} MATCH ? AND t.stories > 0 ORDER BY t.stories DESC LIMIT 60`,
      [match],
    );
    if (!found.length) continue;
    const want = norm(q);
    // Tous les noms d'une fiche sont mis bout à bout dans l'index : on y cherche le nom entier.
    const rank = (x: Named & { names: string }) => (norm(x.name) === want ? 0 : ` ${norm(x.names)} `.includes(` ${want} `) ? 0.5 : 2);
    // Un homonyme obscur ne passe pas devant un héros présent dans cent fois plus d'histoires.
    const [first] = found
      .map((x) => ({ x, score: Math.log(1 + x.stories) - 2.5 * rank(x) }))
      .sort((a, b) => b.score - a.score);
    return { code: first.x.code, name: first.x.name, stories: first.x.stories };
  }
  return null;
}

/** Distance d'édition, bornée : au-delà de `max`, la valeur exacte n'a pas d'intérêt. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** Le passage de la question le plus proche d'un nom mal recopié (« Vicar » pour « Vicаr »). */
export function closestInQuestion(q: string, name: string): string | null {
  const words = q.split(/[^\p{L}\p{N}'’.-]+/u).filter(Boolean);
  const size = name.split(/\s+/).length;
  const want = norm(name);
  const max = Math.max(1, Math.floor(want.length / 3));
  let best: string | null = null;
  let least = max + 1;
  for (let i = 0; i + size <= words.length; i++) {
    const text = words.slice(i, i + size).join(" ");
    const d = distance(norm(text), want, max);
    if (d < least) {
      least = d;
      best = text;
    }
  }
  return best;
}

/** Nom de famille seul quand le nom complet est inconnu (« Giorgio Cavazano », « Barks »). */
async function findPerson(name: string): Promise<Named | null> {
  const direct = await bestMatch("person", name);
  if (direct) return direct;
  const last = name.split(/\s+/).pop() ?? "";
  return last.length >= 4 && last !== name ? bestMatch("person", last) : null;
}

export interface Resolved {
  filters: SearchFilters;
  characters: Named[];
  creators: (Named & { role: "any" | "write" | "draw" })[];
  /** Noms de la question que la base ne connaît pas : dits au visiteur, jamais ignorés en silence. */
  unknown: string[];
}

export async function resolvePlan(plan: Plan, q: string): Promise<Resolved> {
  // Un nom inconnu est parfois mal recopié par le modèle : on reprend celui de la question.
  const find = async (name: string, look: (n: string) => Promise<Named | null>) => {
    const found = await look(name);
    if (found) return found;
    const typed = closestInQuestion(q, name);
    return typed && norm(typed) !== norm(name) ? look(typed) : null;
  };
  const [chars, people] = await Promise.all([
    Promise.all(plan.characters.map((n) => find(n, (x) => bestMatch("character", x)))),
    Promise.all(plan.creators.map((c) => find(c.name, findPerson))),
  ]);
  const unknown = [
    ...plan.characters.filter((_, i) => !chars[i]),
    ...plan.creators.filter((_, i) => !people[i]).map((c) => c.name),
  ];
  const characters = chars.filter((c): c is Named => !!c).filter((c, i, all) => all.findIndex((x) => x.code === c.code) === i);
  const creators = people
    .map((p, i) => (p ? { ...p, role: plan.creators[i].role } : null))
    .filter((p): p is Named & { role: "any" | "write" | "draw" } => !!p);
  const filters: SearchFilters = {
    q: plan.title ?? undefined,
    // Sans précision, des histoires : les couvertures et illustrations les noieraient. Une
    // première apparition peut se faire partout.
    kinds: plan.types.length || plan.title ? plan.types : plan.sort === "date_asc" ? [] : ["n", "k"],
    from: plan.from ? String(plan.from) : undefined,
    to: plan.to ? String(plan.to) : undefined,
    characters: characters.map((c) => c.code),
    creators: creators.map((c) => ({ code: c.code, role: c.role })),
    publishedIn: plan.in ?? undefined,
    notPublishedIn: plan.notIn ?? undefined,
    pagesMin: plan.pagesMin ?? undefined,
    pagesMax: plan.pagesMax ?? undefined,
    // Sans ordre demandé, les plus publiées d'abord : ce sont celles que l'on cherche.
    sort: plan.sort ?? "pubs",
  };
  return { filters, characters, creators, unknown };
}

/** Les mêmes critères, en adresse de la page Recherche (cf. readFilters dans pages/Search). */
export function searchParams(f: SearchFilters): Record<string, string | undefined> {
  return {
    q: f.q || undefined,
    kind: f.kinds?.join(",") || undefined,
    from: f.from,
    to: f.to,
    char: f.characters?.join(",") || undefined,
    by: f.creators?.map((c) => (c.role && c.role !== "any" ? `${c.code}:${c.role}` : c.code)).join(",") || undefined,
    in: f.publishedIn,
    notin: f.notPublishedIn,
    pmin: f.pagesMin ? String(f.pagesMin) : undefined,
    pmax: f.pagesMax ? String(f.pagesMax) : undefined,
    sort: f.sort,
  };
}

// --- Retrouver une histoire d'après un souvenir ---------------------------------------------

const DESCRIBED = 200_000; // ordre de grandeur du nombre d'histoires résumées
const MAX_PER_WORD = 6000; // au-delà, le mot ne distingue plus rien
const SHORTLIST = 14;

const EMPTY_WORDS = new Set(
  (
    "the and with from into story stories comic duck mouse uncle where when which that this they there their then than have about after before over under " +
    "histoire histoires avec dans pour mais dont elle elles leur leurs sont etait etre fait faire quand comme plus tout tous toute cette celle celui chez sans vers " +
    "storia storie dove quando della dello delle degli nella nelle sono viene come perche " +
    "geschichte geschichten eine einen einer nicht sich wird werden oder aber nach ueber uber durch " +
    "historia donde cuando para pero como esta este una unos unas " +
    "verhaal verhalen waar waarin wordt naar over door zijn haar het een"
  ).split(" "),
);

const tidy = (list: string[]) => [...new Set(list.flatMap((w) => norm(w).split(/[^\p{L}\p{N}]+/u)))].filter((w) => w.length >= 3 && !EMPTY_WORDS.has(w));

/**
 * Mots cherchés dans les résumés : ceux de l'assistant, et ceux du lecteur lui-même, puisque
 * les résumés existent aussi dans sa langue. Les noms des personnages reconnus n'aident pas.
 */
export function plotWords(plan: Plan, q: string, names: string[] = []): string[] {
  const cast = new Set(tidy([...names, ...plan.characters]));
  return [...new Set([...tidy(plan.plot), ...tidy([q]).filter((w) => w.length >= 4)])].filter((w) => !cast.has(w)).slice(0, 22);
}

/** Radical simple : « eggs » trouve « egg », « mining » trouve « mine ». */
const stem = (w: string) => (w.length > 5 ? w.replace(/(?:ing|ies|ed|es|s)$/, "") : w.length > 3 ? w.replace(/s$/, "") : w);

export interface Remembered {
  sids: number[];
  /** Histoires que le résumé désigne nettement (0 à 3), en tête de liste. */
  best: number;
}

/** Personnages nommés dans la question sans que l'assistant les ait relevés (« retrouver Goldie »). */
async function extraCast(q: string, known: Named[]): Promise<Named[]> {
  const words = [...new Set(q.split(/[^\p{L}'’-]+/u).filter((w) => /^\p{Lu}\p{L}{3,}/u.test(w)))].slice(0, 6);
  const found = await Promise.all(words.map((w) => bestMatch("character", w)));
  return found.filter(
    (c, i): c is Named =>
      !!c && c.stories >= 15 && norm(c.name).split(/\s+/).includes(norm(words[i])) && !known.some((k) => k.code === c.code),
  );
}

/** Titres proposés par un modèle plus gros ; sans réponse, la recherche se fait sans eux. */
async function recallTitles(q: string, signal?: AbortSignal): Promise<string[]> {
  try {
    const titles = extractJson((await ask({ task: "recall", q }, signal)).text)?.titles;
    return (Array.isArray(titles) ? titles : []).filter((x): x is string => typeof x === "string").slice(0, 3);
  } catch (err) {
    if (signal?.aborted) throw err;
    return [];
  }
}

export async function rememberStory(q: string, plan: Plan, who: Resolved, signal?: AbortSignal): Promise<Remembered> {
  const [extra, guesses] = await Promise.all([extraCast(q, who.characters), recallTitles(q, signal)]);
  const chars = [...who.characters, ...extra];
  const words = plotWords(plan, q, chars.map((c) => c.name));
  const [lists, inTitles, guessed] = await Promise.all([
    Promise.all(
      words.map((w) =>
        rows<{ sid: number }>(`SELECT rowid AS sid FROM fts_desc WHERE fts_desc MATCH ? LIMIT ${MAX_PER_WORD}`, [
          stem(w).length >= 4 ? `"${stem(w)}"*` : `"${w}"`,
        ]),
      ),
    ),
    Promise.all(
      words.map((w) =>
        rows<{ sid: number }>(
          `SELECT r.sid FROM (SELECT rowid FROM fts_story WHERE fts_story MATCH ? ORDER BY rowid LIMIT 80) t
           JOIN story_rank r ON r.rank = t.rowid`,
          [`"${w}"`],
        ),
      ),
    ),
    Promise.all(
      guesses.map(async (g) => {
        const match = ftsWords(g, false);
        if (!match) return [];
        return rows<{ sid: number }>(
          `SELECT r.sid FROM (SELECT rowid FROM fts_story WHERE fts_story MATCH ? ORDER BY rowid LIMIT 3) t
           JOIN story_rank r ON r.rank = t.rowid ORDER BY t.rowid`,
          [match],
        );
      }),
    ),
  ]);

  const score = new Map<number, number>();
  const add = (sid: number, n: number) => score.set(sid, (score.get(sid) ?? 0) + n);
  // Un mot rare pèse bien plus que deux mots courants (« lemming » contre « clé » et « trésor »).
  lists.forEach((list) => {
    if (!list.length || list.length >= MAX_PER_WORD) return;
    const idf = Math.log(DESCRIBED / list.length);
    for (const { sid } of list) add(sid, (idf * idf) / 7);
  });
  inTitles.forEach((list) => list.forEach(({ sid }) => add(sid, list.length < 80 ? 6 : 2)));
  guessed.forEach((list, i) => list.forEach(({ sid }, k) => add(sid, 18 - 3 * i - 5 * k)));
  if (!score.size) return { sids: [], best: 0 };

  // Les plus prometteuses, départagées par les personnages et auteurs cités, la période et le
  // nombre de parutions (on se souvient plus souvent d'un classique).
  const pool = [...score.entries()].sort((a, b) => b[1] - a[1]).slice(0, 160).map(([sid]) => sid);
  const codes = chars.map((c) => c.code);
  const [facts, present] = await Promise.all([
    rows<{ sid: number; pubs: number; date: string | null; creators: string | null; kind: string | null }>(
      `SELECT sid, pubs, date, creators, kind FROM story WHERE sid IN (${placeholders(pool.length)})`,
      pool,
    ),
    codes.length
      ? rows<{ sid: number; n: number }>(
          `SELECT sid, COUNT(*) AS n FROM story_char WHERE sid IN (${placeholders(pool.length)})
           AND charactercode IN (${placeholders(codes.length)}) GROUP BY sid`,
          [...pool, ...codes],
        )
      : Promise.resolve([]),
  ]);
  const cast = new Map(present.map((r) => [r.sid, r.n]));
  const ranked = facts
    .filter((r) => r.kind === "n" || r.kind === "k" || r.kind === null)
    .map((r) => {
      let s = (score.get(r.sid) ?? 0) + 1.3 * Math.log(1 + (r.pubs ?? 0));
      if (codes.length) s += 7 * ((cast.get(r.sid) ?? 0) / codes.length) - 3;
      for (const p of who.creators) s += (r.creators ?? "").includes(`:${p.code}`) ? 6 : -4;
      const year = Number((r.date ?? "").slice(0, 4));
      if (year && ((plan.from && year < plan.from) || (plan.to && year > plan.to))) s -= 5;
      return { sid: r.sid, s };
    })
    .sort((a, b) => b.s - a.s)
    .map((r) => r.sid);
  const sids = ranked.slice(0, 30);
  const best = await pickBest(q, sids.slice(0, SHORTLIST), signal);
  return { sids: [...best, ...sids.filter((sid) => !best.includes(sid))], best: best.length };
}

/** L'assistant relit les résumés trouvés et désigne ceux qui collent vraiment à la question. */
async function pickBest(q: string, sids: number[], signal?: AbortSignal): Promise<number[]> {
  if (!sids.length) return [];
  const list = placeholders(sids.length);
  const [titles, texts] = await Promise.all([
    rows<{ sid: number; title: string | null; date: string | null }>(`SELECT sid, title, date FROM story WHERE sid IN (${list})`, sids),
    rows<{ sid: number; lang: string; text: string }>(`SELECT sid, lang, text FROM story_desc WHERE sid IN (${list})`, sids),
  ]);
  const title = new Map(titles.map((r) => [r.sid, r]));
  const candidates = sids.map((sid, i) => {
    const mine = texts.filter((d) => d.sid === sid);
    const d = mine.find((x) => x.lang === "en") ?? mine.find((x) => x.lang === "fr") ?? mine[0];
    const t = title.get(sid);
    return `${i + 1}. ${t?.title ?? "?"} (${(t?.date ?? "").slice(0, 4)}): ${(d?.text ?? "").slice(0, 260)}`;
  });
  try {
    const answer = await ask({ task: "pick", q, candidates }, signal);
    const best = extractJson(answer.text)?.best;
    return (Array.isArray(best) ? best : [])
      .map((n) => sids[Number(n) - 1])
      .filter((sid, i, all): sid is number => sid !== undefined && all.indexOf(sid) === i)
      .slice(0, 3);
  } catch (err) {
    if (signal?.aborted) throw err;
    return []; // l'ordre calculé ici suffit
  }
}

// --- Réponse complète ----------------------------------------------------------------------

export type Answer =
  | { type: "stories"; filters: SearchFilters; resolved: Resolved; sids: number[]; total: number; capped: boolean }
  | { type: "memory"; resolved: Resolved; sids: number[]; best: number }
  | { type: "issues"; issues: IssueHit[]; publication: string; number: string }
  | { type: "stats"; resolved: Resolved };

export const ANSWER_SIZE = 24;

/** La fiche de critères d'une question. Lève une erreur si l'assistant ne répond pas. */
export async function makePlan(q: string, signal?: AbortSignal): Promise<Plan> {
  const answer = await ask({ task: "plan", q }, signal);
  const raw = extractJson(answer.text);
  if (!raw) throw new Error("no plan");
  return readPlan(raw);
}

export async function answerQuestion(q: string, signal?: AbortSignal): Promise<Answer> {
  const plan = await makePlan(q, signal);
  if (plan.publication && plan.number) {
    const issues = await issuesByName(plan.publication, plan.number, plan.from);
    if (issues.length || plan.kind === "issue") {
      return { type: "issues", issues, publication: plan.publication, number: plan.number };
    }
  }
  const resolved = await resolvePlan(plan, q);
  if (plan.kind === "stats") return { type: "stats", resolved };
  if (plan.plot.length) {
    const found = await rememberStory(q, plan, resolved, signal);
    if (found.sids.length) return { type: "memory", resolved, ...found };
  }
  return searchAnswer(resolved);
}

async function searchAnswer(resolved: Resolved): Promise<Answer> {
  let filters = resolved.filters;
  if (!hasCriteria(filters)) return { type: "stories", filters, resolved, sids: [], total: 0, capped: false };
  let page = await searchStories(filters, 0, ANSWER_SIZE);
  // Un titre cité de mémoire est rarement exact : sans résultat, on le cherche aussi dans les résumés.
  if (!page.total && filters.q) {
    filters = { ...filters, inDescriptions: true };
    page = await searchStories(filters, 0, ANSWER_SIZE);
  }
  return { type: "stories", filters, resolved, sids: page.sids, total: page.total, capped: page.capped };
}
