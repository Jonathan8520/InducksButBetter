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
import { ftsTrigram, ftsWords, nameKey, norm } from "../lib/text";
import { exactStoryCode, issues as issuesIn, issuesByName, issuesOf, issueYear, publicationsByName, type IssueHit, type PublicationHit } from "./omni";
import { closestInQuestion, plotWords, readPlan, stem, type Plan } from "../lib/plan";
import { countryName, dataLanguages } from "../lib/inducks";
import { hasCriteria, keepMatching, searchStories, type SearchFilters } from "./search";

// --- Noms -> codes ------------------------------------------------------------------------

interface Named {
  code: string;
  name: string;
  stories: number;
  /** Le nom tel que la question l'écrit (« Miss Tick » pour Magica De Spell). */
  asked?: string;
}

const ARTICLES = /^(?:le|la|les|l'|the|der|die|das|il|lo|gli|el|los|las|o|os|de|het|den|oncle|uncle|onkel|zio|tio|oom)\s+/i;

/** « Tic & Tac », « Tic et Tac », « Cip e Ciop » : les groupes sont aussi rangés sans leur « et ». */
const withoutAnd = (name: string) =>
  nameKey(name)
    .split(" ")
    .filter((w) => !/^(?:and|et|und|e|y|en|og|och|ja)$/.test(w))
    .join(" ");

/** Inducks range aussi des fiches comme « (no one) » ou « unknown / Mexican studio ». */
const REAL = "name NOT LIKE '(%' AND name NOT LIKE 'unknown%'";

/** Nom exact, dans n'importe quelle langue : une seule lecture (table name_index). */
async function exactName(table: "person" | "character", name: string): Promise<Named | null> {
  const [found] = await rows<Named>(`SELECT code, name, stories FROM name_index WHERE norm = ? AND kind = ? AND ${REAL} ORDER BY stories DESC LIMIT 1`, [
    nameKey(name),
    table === "person" ? "p" : "c",
  ]);
  return found ?? null;
}

/** Les duos que la base range sous deux fiches : « Tic et Tac », ce sont Tic, et Tac. */
const DUOS: Record<string, Named[]> = {
  CD: [
    { code: "Chip", name: "Chip", stories: 4357 },
    { code: "Dale", name: "Dale", stories: 4372 },
  ],
};

/** Le nom exact d'abord, puis celui qui commence pareil, puis le plus présent dans la base. */
async function bestMatch(table: "person" | "character", name: string): Promise<Named | null> {
  const fts = table === "person" ? "fts_person" : "fts_character";
  const stripped = name.replace(/^l['’]/i, "").replace(ARTICLES, "");
  const tries = [...new Set([name, stripped])];
  for (const q of [...tries, withoutAnd(name)]) {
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
  /** Aucun critère ne vient de la question (« bonjour ») : toute la base n'est pas une réponse. */
  empty?: boolean;
}

export async function resolvePlan(plan: Plan, q: string): Promise<Resolved> {
  // Un nom inconnu est parfois mal recopié par le modèle : on reprend celui de la question.
  const find = async (name: string, look: (n: string) => Promise<Named | null>) => {
    const found = await look(name);
    if (found) return found;
    const typed = closestInQuestion(q, name);
    return typed && norm(typed) !== norm(name) ? look(typed) : null;
  };
  // Le modèle range parfois un auteur parmi les personnages (« Vicar »). Les plus connus ont été
  // dessinés dans quelques histoires : c'est l'écart entre les deux nombres qui tranche.
  const misplaced = await Promise.all(
    plan.characters.map(async (n) => {
      const [character, person] = await Promise.all([exactName("character", n), exactName("person", n)]);
      return !!person && person.stories >= 20 && person.stories >= 15 * (character?.stories ?? 0);
    }),
  );
  const named = {
    characters: plan.characters.filter((_, i) => !misplaced[i]),
    creators: [...plan.creators, ...plan.characters.filter((_, i) => misplaced[i]).map((name) => ({ name, role: "any" as const }))],
  };
  const asked = [...plan.in, ...plan.notIn];
  const [chars, people, countries] = await Promise.all([
    Promise.all(named.characters.map((n) => find(n, (x) => bestMatch("character", x)))),
    Promise.all(named.creators.map((c) => find(c.name, findPerson))),
    asked.length ? rows<{ code: string }>(`SELECT code FROM country WHERE code IN (${placeholders(asked.length)})`, asked) : [],
  ]);
  const known = (code: string) => countries.some((c) => c.code === code);
  const unknown = [
    ...named.characters.filter((_, i) => !chars[i]),
    ...named.creators.filter((_, i) => !people[i]).map((c) => c.name),
    ...asked.filter((code) => !known(code)).map((code) => countryName(code)),
    ...plan.dropped,
  ];
  const characters = chars.flatMap((c, i) => (c ? (DUOS[c.code] ?? [c]).map((x) => ({ ...x, asked: named.characters[i] })) : [])).filter((c, i, all) => all.findIndex((x) => x.code === c.code) === i);
  const creators = people
    .map((p, i) => (p ? { ...p, role: named.creators[i].role, asked: named.creators[i].name } : null))
    .filter((p) => p !== null);
  const filters: SearchFilters = {
    q: plan.title ?? undefined,
    // Sans précision, des histoires : les couvertures et illustrations les noieraient. La
    // première apparition d'un personnage peut se faire partout.
    kinds: plan.types.length || plan.title ? plan.types : plan.sort === "date_asc" && characters.length ? [] : ["n", "k"],
    from: plan.from ? String(plan.from) : undefined,
    to: plan.to ? String(plan.to) : undefined,
    characters: characters.map((c) => c.code),
    creators: creators.map((c) => ({ code: c.code, role: c.role })),
    publishedIn: plan.in.filter(known).join(",") || undefined,
    notPublishedIn: plan.notIn.filter(known).join(",") || undefined,
    pagesMin: plan.pagesMin ?? undefined,
    pagesMax: plan.pagesMax ?? undefined,
    // Sans ordre demandé, les plus publiées d'abord : ce sont celles que l'on cherche.
    sort: plan.sort ?? "pubs",
  };
  const nothing = !characters.length && !creators.length && !filters.q && !plan.from && !plan.to && !filters.publishedIn && !filters.notPublishedIn && !plan.pagesMin && !plan.pagesMax;
  return { filters, characters, creators, unknown, empty: nothing && (unknown.length > plan.dropped.length || (!plan.types.length && !plan.sort)) };
}

/** Codes déjà reconnus, donnés à l'assistant quand il doit écrire une requête. */
export const sqlHints = (who: Resolved): string => {
  const line = (kind: string) => (c: Named) => `"${c.asked ?? c.name}"${c.asked && nameKey(c.asked) !== nameKey(c.name) ? ` (${c.name})` : ""} = ${kind} code '${c.code}'`;
  return [...who.characters.map(line("character")), ...who.creators.map(line("person"))].join("; ");
};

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
const CANDIDATES = 20;
const SHORTLIST = 14;

export interface Remembered {
  sids: number[];
  /** Histoires que le résumé désigne nettement (0 à 3), en tête de liste. */
  best: number;
}

/** Des mois avant d'être des prénoms : « in May 1950 » ne parle pas des nièces de Daisy. */
const MONTHS = new Set(["april", "may", "june", "abril", "mayo", "junio"]);

/** Personnages nommés dans la question sans que l'assistant les ait relevés (« retrouver Goldie »). */
async function extraCast(q: string, known: Named[]): Promise<Named[]> {
  const words = [...new Set(q.split(/[^\p{L}'’-]+/u).filter((w) => /^\p{Lu}\p{L}{3,}/u.test(w) && !MONTHS.has(norm(w))))].slice(0, 6);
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

export async function rememberStory(q: string, plan: Plan, who: Resolved, titles: Promise<string[]> | null, signal?: AbortSignal): Promise<Remembered> {
  const [extra, guesses] = await Promise.all([extraCast(q, who.characters), titles ?? []]);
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
    .map((x) => x.rank);
  const shortlist = await respecting(who.filters, likely);
  if (!shortlist.length) return { sids: [], best: 0 };
  const facts = await rows<Memory>(`SELECT * FROM story_memory WHERE rank IN (${placeholders(shortlist.length)})`, shortlist);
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
  // Sans assistant (titles = null), l'ordre calculé ici suffit.
  const best = titles ? await pickBest(q, ranked.slice(0, SHORTLIST), signal) : [];
  const sids = ranked.slice(0, 30).map((r) => r.sid);
  return { sids: [...best, ...sids.filter((sid) => !best.includes(sid))], best: best.length };
}

/** Les candidates qui respectent aussi les critères nets de la question (pays, type, pages). */
async function respecting(f: SearchFilters, likely: number[]): Promise<number[]> {
  if (!f.publishedIn && !f.notPublishedIn && !f.pagesMin && !f.pagesMax && f.kinds?.length !== 1) return likely.slice(0, CANDIDATES);
  const pool = likely.slice(0, 5 * CANDIDATES);
  const found = await rows<{ rank: number; sid: number }>(`SELECT rank, sid FROM story_rank WHERE rank IN (${placeholders(pool.length)})`, pool);
  const kept = new Set(await keepMatching(found.map((x) => x.sid), f));
  const ranks = new Set(found.filter((x) => kept.has(x.sid)).map((x) => x.rank));
  return pool.filter((rank) => ranks.has(rank)).slice(0, CANDIDATES);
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

export type Answer = (
  | { type: "stories"; filters: SearchFilters; resolved: Resolved; sids: number[]; total: number; capped: boolean }
  | { type: "memory"; resolved: Resolved; sids: number[]; best: number }
  /** Un code d'histoire (« W OS 386-02 »). */
  | { type: "story"; storycode: string }
  /** `sure` : un seul numéro possible, autant l'ouvrir. `of` : la publication, demandée sans numéro. */
  | { type: "issues"; issues: IssueHit[]; what: string; sure: boolean; of?: PublicationHit }
  | { type: "stats"; resolved: Resolved }
) & {
  /** Trouvé sans l'assistant, qui ne répondait pas. */
  offline?: boolean;
};

export const ANSWER_SIZE = 24;

/** La fiche de critères d'une question. Lève une erreur si l'assistant ne répond pas. */
export async function makePlan(q: string, signal?: AbortSignal): Promise<Plan> {
  const answer = await ask({ task: "plan", q }, signal);
  const raw = extractJson(answer.text);
  if (!raw) throw new Error("no plan");
  return readPlan(raw);
}

/** Une publication et rien d'autre à chercher : ses numéros. « Les plus longues histoires de Topolino » n'en est pas. */
const wantsIssues = (p: Plan) =>
  p.kind !== "stats" &&
  !p.characters.length && !p.creators.length && !p.plot.length && !p.title && !p.in.length && !p.notIn.length && !p.pagesMin && !p.pagesMax &&
  (p.kind === "issue" || (!p.types.some((k) => k !== "n" && k !== "k") && (!p.sort || p.sort === "date_desc" || p.sort === "date_asc")));

/** Où en est la réponse, pour le dire pendant l'attente. */
export type Stage = "reading" | "searching";

export async function answerQuestion(q: string, signal?: AbortSignal, onStage?: (stage: Stage) => void): Promise<Answer> {
  // Un code d'histoire, un titre de magazine et un numéro : lus sans assistant.
  if (/\d/.test(q) && q.split(/\s+/).length <= 7) {
    // Un nombre seul (« 1985 », « 80s ») est une année : la base a pourtant des codes de ce genre.
    const storycode = /\p{L}/u.test(q) && !/^\d+s$/i.test(q) ? await exactStoryCode(q) : null;
    if (storycode) return { type: "story", storycode };
    const exact = (await issuesIn(q)).filter((i) => nameKey(`${i.publicationTitle} ${i.number}`) === nameKey(q));
    if (exact.length) return { type: "issues", issues: exact, what: q, sure: exact.length === 1 };
  }
  // Une longue phrase est sans doute un souvenir : les titres se demandent en même temps que les
  // critères, pour ne pas attendre deux fois.
  const early = q.split(/\s+/).length >= 7 ? recallTitles(q, signal) : null;
  early?.catch(() => {});
  const plan = await makePlan(q, signal);
  onStage?.("searching");
  const { publication, number, from } = plan;
  if (publication && number) {
    const issues = await issuesByName(publication, number, from);
    if (issues.length || plan.kind === "issue") {
      return { type: "issues", issues, what: `${publication} ${number}`, sure: issues.length === 1 && (!from || issueYear(issues[0]) === from) };
    }
  } else if (publication && wantsIssues(plan)) {
    // « Le dernier numéro de Picsou Magazine », « Picsou Magazine en 1985 ».
    const [of] = await publicationsByName(publication, 1);
    if (of) return { type: "issues", issues: await issuesOf(of.code, from), what: of.title, sure: false, of };
  }
  // La recherche d'histoires ne sait pas se limiter à une publication : on le dit.
  if (publication && plan.kind !== "stats") plan.dropped.push(publication);
  const resolved = await resolvePlan(plan, q);
  if (plan.kind === "stats") return { type: "stats", resolved };
  if (plan.plot.length && (!plan.types.length || plan.types.some((k) => k === "n" || k === "k"))) {
    const found = await rememberStory(q, plan, resolved, early ?? recallTitles(q, signal), signal);
    if (found.sids.length) return { type: "memory", resolved, ...found };
  }
  return searchAnswer(resolved);
}

/** « Jamais publié en France », « unpublished in Italy »… */
const NEVER = /^(?:jamais|inedit\w*|never|unpublished|nie|niemals|unveroffentlicht\w*|mai|nunca|nooit|ongepubliceerd\w*)$/;
/** Un pays n'est un critère que si la question parle de parution : « Island in the Sky » n'est pas l'Islande. */
const PRINTED = /\b(?:publi|unpubli|paru|inedit|edite|print|erschien|veroffentlich|unveroffentlich|pubblic|uscit|uitgeg|versche|ongepubli)/;
/** Mots qui tournent autour d'une question sans rien raconter. */
const FILLER = /^(?:publi\w*|unpubli\w*|print\w*|parue?s?|pubblic\w*|veroffent\w*|unveroffent\w*|erschien\w*|verschen\w*|jamais|never|nunca|nooit|niemals|inedit\w*|histoires?|stor(?:y|ies|ia|ie)|comics?|geschichten?|historias?|verhalen|dessine\w*|drawn|ecrit\w*|written|toutes?|avec|with|from|dans|quelles?|which|what|welche\w*|cuales|quali|show|liste?|tutte|alle|todas)$/;
/** Ce qui précède un nom de famille seul : « histoires de Barks », « stories by Rosa ». */
const BY = /^(?:de|d|par|by|von|vom|di|da|del|van|door|por|of|av|af)$/;
const SHORT_COUNTRY: Record<string, string> = { US: "us", USA: "us", UK: "uk", GB: "uk" };

/**
 * Sans assistant : le numéro, les noms de personnages, d'auteurs et de pays que la base
 * reconnaît, et les années. S'il reste de quoi raconter une histoire, ces mots se cherchent
 * dans les résumés. null si rien n'est reconnu (il reste les mots des titres).
 */
export async function answerOffline(q: string): Promise<Answer | null> {
  const issues = await issuesIn(q);
  if (issues.length) return { type: "issues", issues, what: q, sure: issues.length === 1, offline: true };
  const words = q.split(/[^\p{L}\p{N}'’.-]+/u).map((w) => w.replace(/^(?:l|d)['’]|[.'’-]+$/giu, "")).filter(Boolean).slice(0, 24);
  const plain = words.map((w) => nameKey(w));
  const spans: { at: number; size: number; key: string }[] = [];
  for (let size = Math.min(4, words.length); size >= 1; size--) {
    for (let at = 0; at + size <= words.length; at++) {
      const text = words.slice(at, at + size).join(" ");
      if (size > 1 || (/^\p{Lu}\p{L}{3,}/u.test(text) && !MONTHS.has(plain[at]) && !FILLER.test(plain[at]))) spans.push({ at, size, key: nameKey(text) });
    }
  }
  const printed = PRINTED.test(norm(q));
  const [found, countries] = await Promise.all([
    spans.length
      ? rows<Named & { norm: string; kind: "c" | "p" }>(
          `SELECT norm, kind, code, name, stories FROM name_index WHERE norm IN (${placeholders(spans.length)}) AND stories >= 20 AND ${REAL} ORDER BY stories DESC`,
          spans.map((x) => x.key),
        )
      : [],
    printed ? rows<{ code: string; name: string }>("SELECT code, name FROM country_name WHERE lang IN (?, 'en')", dataLanguages().slice(0, 1)) : [],
  ]);
  const taken = new Set<number>();
  const places: { at: number; code: string }[] = [];
  const who: Resolved = { filters: {}, characters: [], creators: [], unknown: [] };
  const bySurname = new Set<string>();
  for (const { at, size, key } of spans) {
    const cells = Array.from({ length: size }, (_, i) => at + i);
    if (cells.some((i) => taken.has(i))) continue;
    const country = countries.find((x) => nameKey(x.name) === key);
    // « Berg », « Ring », « Winter » sont des mots avant d'être des noms de famille.
    const surname = (x: { kind: string; name: string; stories: number }) => x.kind === "p" && size === 1 && nameKey(x.name) !== key;
    const hit = found.find((x) => x.norm === key && (!surname(x) || BY.test(plain[at - 1] ?? "") || (at === 0 && x.stories >= 1000)));
    if (!hit && !country) continue;
    cells.forEach((i) => taken.add(i));
    if (country) {
      places.push({ at, code: country.code });
      continue;
    }
    const { code, name, stories, kind } = hit!;
    if (kind === "p") {
      if (surname(hit!)) bySurname.add(code);
      if (!who.creators.some((x) => x.code === code)) who.creators.push({ code, name, stories, role: "any" });
    } else who.characters.push(...(DUOS[code] ?? [{ code, name, stories }]).filter((c) => !who.characters.some((x) => x.code === c.code)));
  }
  words.forEach((w, at) => {
    if (!printed || taken.has(at) || !SHORT_COUNTRY[w]) return;
    taken.add(at);
    places.push({ at, code: SHORT_COUNTRY[w] });
  });
  // Les pays nommés après « jamais » sont exclus ; s'il n'y en a pas après, il porte sur le précédent
  // (« nie in Deutschland erschienen », « in Italia mai pubblicate »).
  const never = plain.findIndex((w) => NEVER.test(w));
  const after = places.filter((x) => x.at > never);
  const excluded = never < 0 ? [] : after.length ? after : places.slice(-1);
  const included = places.filter((x) => !excluded.includes(x));
  const codes = (list: typeof places) => [...new Set(list.map((x) => x.code))].join(",") || undefined;
  // « en 1950 », « entre 1950 et 1960 ».
  const years = words.flatMap((w, i) => (/^(?:19|20)\d\d$/.test(w) ? [taken.add(i) && w] : [])).sort();
  if (never >= 0 && !places.length) who.unknown.push(words.slice(never).join(" "));
  const resolve = (creators: Resolved["creators"]): Resolved => ({
    ...who,
    creators,
    filters: {
      kinds: ["n", "k"],
      sort: "pubs",
      characters: who.characters.map((c) => c.code),
      creators: creators.map((c) => ({ code: c.code, role: "any" })),
      publishedIn: codes(included),
      notPublishedIn: codes(excluded),
      from: years[0],
      to: years.at(-1),
    },
  });
  const rest = words.filter((w, i) => !taken.has(i) && w.length >= 4 && !FILLER.test(plain[i]));
  // Tel quel, puis sans les noms de famille seuls si rien ne correspond.
  for (const creators of [who.creators, who.creators.filter((c) => !bySurname.has(c.code))]) {
    if (!who.characters.length && !creators.length && !places.length && !years.length) continue;
    const resolved = resolve(creators);
    if (rest.length >= 2) {
      const story = await rememberStory(rest.join(" "), readPlan({ plot: rest, from: years[0], to: years.at(-1) }), resolved, null);
      if (story.sids.length) return { type: "memory", resolved, ...story, offline: true };
    }
    const answer = await searchAnswer(resolved);
    if (answer.type === "stories" && answer.total) return { ...answer, offline: true };
    if (!bySurname.size) return null;
  }
  return null;
}

/** Les fiches dont la question est le nom, le surnom ou le nom de famille (« Picsou », « Barks »). */
export async function namedExactly(q: string): Promise<{ characters: Named[]; people: Named[] }> {
  const [character, person] = await Promise.all([bestExact("character", q), bestExact("person", q)]);
  // Un homonyme de trois histoires n'a rien à faire à côté d'Oncle Picsou.
  const most = Math.max(character?.stories ?? 0, person?.stories ?? 0);
  const keep = (x: Named | null) => (x && x.stories > 0 && x.stories * 20 >= most ? [x] : []);
  return { characters: keep(character).flatMap((c) => DUOS[c.code] ?? [c]), people: keep(person) };
}
const bestExact = async (table: "person" | "character", q: string) => (await exactName(table, q)) ?? (table === "character" ? exactName(table, withoutAnd(q)) : null);

async function searchAnswer(resolved: Resolved): Promise<Answer> {
  let filters = resolved.filters;
  // Restent alors les mots de la question, cherchés dans les titres (pages/Ask.tsx).
  if (resolved.empty) filters = {};
  if (!hasCriteria(filters)) return { type: "stories", filters, resolved, sids: [], total: 0, capped: false };
  let page = await searchStories(filters, 0, ANSWER_SIZE);
  // Un titre cité de mémoire est rarement exact : sans résultat, on le cherche aussi dans les résumés.
  if (!page.total && filters.q) {
    filters = { ...filters, inDescriptions: true };
    page = await searchStories(filters, 0, ANSWER_SIZE);
  }
  return { type: "stories", filters, resolved, sids: page.sids, total: page.total, capped: page.capped };
}
