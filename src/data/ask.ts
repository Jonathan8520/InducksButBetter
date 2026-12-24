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
import { closestInQuestion, plotWords, readPlan, stem, type Plan } from "../lib/plan";
import { hasCriteria, searchStories, type SearchFilters } from "./search";

// --- Noms -> codes ------------------------------------------------------------------------

interface Named {
  code: string;
  name: string;
  stories: number;
}

const ARTICLES = /^(?:le|la|les|l'|the|der|die|das|il|lo|gli|el|los|las|o|os|de|het|den|oncle|uncle|onkel|zio|tio|oom)\s+/i;

/** Nom exact, dans n'importe quelle langue : une seule lecture (table name_index). */
async function exactName(table: "person" | "character", name: string): Promise<Named | null> {
  const [found] = await rows<Named>("SELECT code, name, stories FROM name_index WHERE norm = ? AND kind = ? ORDER BY stories DESC LIMIT 1", [
    norm(name).trim(),
    table === "person" ? "p" : "c",
  ]);
  return found ?? null;
}

/** Le nom exact d'abord, puis celui qui commence pareil, puis le plus présent dans la base. */
async function bestMatch(table: "person" | "character", name: string): Promise<Named | null> {
  const fts = table === "person" ? "fts_person" : "fts_character";
  const stripped = name.replace(/^l['’]/i, "").replace(ARTICLES, "");
  const tries = [...new Set([name, stripped])];
  for (const q of tries) {
    const found = await exactName(table, q);
    // Un homonyme de trois histoires n'est sans doute pas celui qu'on cherche : on regarde plus loin.
    if (found && found.stories >= 10) return found;
  }
  for (const q of tries) {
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
  // Le modèle range parfois un auteur parmi les personnages (« Vicar »). Un nom que seule la
  // liste des auteurs connaît change de colonne.
  const misplaced = await Promise.all(
    plan.characters.map(async (n) => {
      const [character, person] = await Promise.all([exactName("character", n), exactName("person", n)]);
      return !!person && person.stories >= 20 && (character?.stories ?? 0) < 5;
    }),
  );
  const named = {
    characters: plan.characters.filter((_, i) => !misplaced[i]),
    creators: [...plan.creators, ...plan.characters.filter((_, i) => misplaced[i]).map((name) => ({ name, role: "any" as const }))],
  };
  const [chars, people] = await Promise.all([
    Promise.all(named.characters.map((n) => find(n, (x) => bestMatch("character", x)))),
    Promise.all(named.creators.map((c) => find(c.name, findPerson))),
  ]);
  const unknown = [
    ...named.characters.filter((_, i) => !chars[i]),
    ...named.creators.filter((_, i) => !people[i]).map((c) => c.name),
  ];
  const characters = chars.filter((c): c is Named => !!c).filter((c, i, all) => all.findIndex((x) => x.code === c.code) === i);
  const creators = people
    .map((p, i) => (p ? { ...p, role: named.creators[i].role } : null))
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

/** Codes déjà reconnus, donnés à l'assistant quand il doit écrire une requête. */
export const sqlHints = (who: Resolved): string =>
  [...who.characters.map((c) => `${c.name} = character ${c.code}`), ...who.creators.map((c) => `${c.name} = person ${c.code}`)].join("; ");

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
const MAX_PER_WORD = 4000; // les plus publiées d'abord : au-delà, le mot ne distingue plus rien
const CANDIDATES = 36;
const SHORTLIST = 14;

export interface Remembered {
  sids: number[];
  /** Histoires que le résumé désigne nettement (0 à 3), en tête de liste. */
  best: number;
}

/** Personnages nommés dans la question sans que l'assistant les ait relevés (« retrouver Goldie »). */
async function extraCast(q: string, known: Named[]): Promise<Named[]> {
  const words = [...new Set(q.split(/[^\p{L}'’-]+/u).filter((w) => /^\p{Lu}\p{L}{3,}/u.test(w)))].slice(0, 6);
  const found = await Promise.all(words.map((w) => exactName("character", w)));
  return found.filter((c): c is Named => !!c && c.stories >= 15 && !known.some((k) => k.code === c.code));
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

export async function rememberStory(q: string, plan: Plan, who: Resolved, titles: Promise<string[]>, signal?: AbortSignal): Promise<Remembered> {
  const [extra, guesses] = await Promise.all([extraCast(q, who.characters), titles]);
  const chars = [...who.characters, ...extra];
  const words = plotWords(plan, q, chars.map((c) => c.name));
  const byRank = (table: "fts_desc" | "fts_story", match: string, limit: number) =>
    rows<{ rank: number }>(`SELECT rowid AS rank FROM ${table} WHERE ${table} MATCH ? LIMIT ${limit}`, [match]);
  const [lists, inTitles, guessed] = await Promise.all([
    Promise.all(words.map((w) => byRank("fts_desc", stem(w).length >= 4 ? `"${stem(w)}"*` : `"${w}"`, MAX_PER_WORD))),
    // Dans les titres, seuls les mots les plus parlants de l'assistant.
    Promise.all(words.slice(0, 6).map((w) => byRank("fts_story", `"${w}"`, 60))),
    Promise.all(
      guesses.map((g) => {
        const match = ftsWords(g, false);
        return match ? byRank("fts_story", match, 3) : [];
      }),
    ),
  ]);

  const score = new Map<number, number>();
  const add = (rank: number, n: number) => score.set(rank, (score.get(rank) ?? 0) + n);
  // Un mot rare pèse bien plus que deux mots courants (« lemming » contre « clé » et « trésor »).
  lists.forEach((list) => {
    if (!list.length) return;
    const idf = Math.log(DESCRIBED / (list.length < MAX_PER_WORD ? list.length : 3 * MAX_PER_WORD));
    for (const { rank } of list) add(rank, (idf * idf) / 7);
  });
  inTitles.forEach((list) => list.forEach(({ rank }) => add(rank, list.length < 60 ? 6 : 2)));
  guessed.forEach((list, i) => list.forEach(({ rank }, k) => add(rank, 18 - 3 * i - 5 * k)));
  if (!score.size) return { sids: [], best: 0 };

  // On se souvient plus souvent d'un classique : à score égal, le plus publié passe devant. Le
  // rang de popularité est déjà connu, et range les candidates au même endroit de la base.
  const likely = [...score.entries()]
    .map(([rank, s]) => ({ rank, s: s - 0.65 * Math.log(rank) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, CANDIDATES)
    .map((x) => x.rank);
  const facts = await rows<Memory>(`SELECT * FROM story_memory WHERE rank IN (${placeholders(likely.length)})`, likely);
  const ranked = facts
    .map((r) => {
      let s = (score.get(r.rank) ?? 0) + 1.3 * Math.log(1 + (r.pubs ?? 0));
      if (chars.length) s += (7 * chars.filter((c) => (r.chars ?? "").includes(`|${c.code}|`)).length) / chars.length - 3;
      for (const p of who.creators) s += (r.creators ?? "").includes(`:${p.code}`) ? 6 : -4;
      const year = Number((r.date ?? "").slice(0, 4));
      if (year && ((plan.from && year < plan.from) || (plan.to && year > plan.to))) s -= 5;
      return { r, s };
    })
    .sort((a, b) => b.s - a.s)
    .map((x) => x.r);
  const best = await pickBest(q, ranked.slice(0, SHORTLIST), signal);
  const sids = ranked.slice(0, 30).map((r) => r.sid);
  return { sids: [...best, ...sids.filter((sid) => !best.includes(sid))], best: best.length };
}

/** Une candidate : de quoi la départager, en une ligne (table story_memory). */
interface Memory {
  rank: number;
  sid: number;
  title: string | null;
  date: string | null;
  pubs: number | null;
  creators: string | null;
  chars: string | null;
  text: string | null;
}

/** L'assistant relit les résumés trouvés et désigne ceux qui collent vraiment à la question. */
async function pickBest(q: string, list: Memory[], signal?: AbortSignal): Promise<number[]> {
  if (!list.length) return [];
  const candidates = list.map((r, i) => `${i + 1}. ${r.title ?? "?"} (${(r.date ?? "").slice(0, 4)}): ${r.text ?? ""}`);
  try {
    const answer = await ask({ task: "pick", q, candidates }, signal);
    const best = extractJson(answer.text)?.best;
    return (Array.isArray(best) ? best : [])
      .map((n) => list[Number(n) - 1]?.sid)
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

/** Où en est la réponse, pour le dire pendant l'attente. */
export type Stage = "reading" | "searching";

export async function answerQuestion(q: string, signal?: AbortSignal, onStage?: (stage: Stage) => void): Promise<Answer> {
  // Une longue phrase est sans doute un souvenir : les titres se demandent en même temps que les
  // critères, pour ne pas attendre deux fois.
  const early = q.split(/\s+/).length >= 7 ? recallTitles(q, signal) : null;
  early?.catch(() => {});
  const plan = await makePlan(q, signal);
  onStage?.("searching");
  if (plan.publication && plan.number) {
    const issues = await issuesByName(plan.publication, plan.number, plan.from);
    if (issues.length || plan.kind === "issue") {
      return { type: "issues", issues, publication: plan.publication, number: plan.number };
    }
  }
  const resolved = await resolvePlan(plan, q);
  if (plan.kind === "stats") return { type: "stats", resolved };
  if (plan.plot.length) {
    const found = await rememberStory(q, plan, resolved, early ?? recallTitles(q, signal), signal);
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
