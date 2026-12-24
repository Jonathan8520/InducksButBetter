/**
 * « Demander » : une question en langage courant devient une recherche.
 *
 * L'assistant ne lit pas la base et n'écrit pas les codes : il range la question dans une
 * fiche de critères (functions/_lib/askPrompt.ts). Tout le reste se passe ici, sur la vraie
 * base : retrouver les noms, chercher dans les résumés, vérifier les titres devinés. Une
 * histoire affichée existe donc toujours, et le visiteur voit et corrige les critères.
 */
import { fanOut, placeholders, rows } from "../db/client";
import { ask, extractJson } from "../lib/ai";
import { ftsTrigram, ftsWords, nameKey, norm, SMALL } from "../lib/text";
import { exactStoryCode, issues as issuesIn, issuesByName, issuesOf, issueYear, publicationsByName, REAL_NAME, sameTitle, splitNumber, type IssueHit, type PublicationHit } from "./omni";
import { closestInQuestion, plotWords, readPlan, stem, type Plan } from "../lib/plan";
import { countryName, dataLanguages } from "../lib/inducks";
import { homeCountry } from "../lib/homeCountry";
import { figure, type Figure } from "./figures";
import { dbInfo } from "./home";
import { hasCriteria, keepMatching, searchStories, STORY_KINDS, type SearchFilters } from "./search";

// --- Noms -> codes ------------------------------------------------------------------------

interface Named {
  code: string;
  name: string;
  /** Tout ce que compte la fiche : départage deux homonymes. */
  weight: number;
}

const ARTICLES = /^(?:le|la|les|l'|the|der|die|das|il|lo|gli|el|los|las|o|os|de|het|den|oncle|uncle|onkel|zio|tio|oom)\s+/i;

/** « Tic & Tac », « Tic et Tac », « Cip e Ciop » : les groupes sont aussi rangés sans leur « et ». */
const withoutAnd = (name: string) =>
  nameKey(name)
    .split(" ")
    .filter((w) => !/^(?:and|et|und|e|y|en|og|och|ja)$/.test(w))
    .join(" ");

/** Nom exact, dans n'importe quelle langue : une seule lecture (table name_index). */
async function exactName(table: "person" | "character", name: string): Promise<Named | null> {
  const [found] = await rows<Named>(`SELECT code, name, weight FROM name_index WHERE norm = ? AND kind = ? AND ${REAL_NAME} ORDER BY weight DESC LIMIT 1`, [
    nameKey(name),
    table === "person" ? "p" : "c",
  ]);
  return found ?? null;
}

/** Les duos que la base range sous deux fiches : « Tic et Tac », ce sont Tic, et Tac. */
const DUOS: Record<string, Named[]> = {
  CD: [
    { code: "Chip", name: "Chip", weight: 4357 },
    { code: "Dale", name: "Dale", weight: 4372 },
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
    if (found && found.weight >= 10) return found;
  }
  for (const q of tries) {
    const match = ftsTrigram(q);
    if (!match) continue;
    const found = await rows<Named & { names: string }>(
      `SELECT t.code, t.name, t.entries AS weight, f.text AS names FROM ${fts} f JOIN ${table} t ON t.code = f.key
       WHERE ${fts} MATCH ? AND t.entries > 0 ORDER BY t.entries DESC LIMIT 60`,
      [match],
    );
    if (!found.length) continue;
    const want = norm(q);
    // Tous les noms d'une fiche sont mis bout à bout dans l'index : on y cherche le nom entier.
    const rank = (x: Named & { names: string }) => (norm(x.name) === want ? 0 : ` ${norm(x.names)} `.includes(` ${want} `) ? 0.5 : 2);
    // Un homonyme obscur ne passe pas devant un héros présent dans cent fois plus d'histoires.
    const [first] = found
      .map((x) => ({ x, score: Math.log(1 + x.weight) - 2.5 * rank(x) }))
      .sort((a, b) => b.score - a.score);
    return { code: first.x.code, name: first.x.name, weight: first.x.weight };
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
      return !!person && person.weight >= 20 && person.weight >= 15 * (character?.weight ?? 0);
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
  const characters = chars.flatMap((c) => (c ? (DUOS[c.code] ?? [c]) : [])).filter((c, i, all) => all.findIndex((x) => x.code === c.code) === i);
  const creators = people
    .map((p, i) => (p ? { ...p, role: named.creators[i].role } : null))
    .filter((p) => p !== null);
  const filters: SearchFilters = {
    q: plan.title ?? undefined,
    // Sans précision, des histoires : les couvertures et illustrations les noieraient.
    kinds: plan.types.length || plan.title ? plan.types : STORY_KINDS,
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

/** Les mêmes critères, en adresse de la page Recherche (cf. readFilters dans pages/Search). */
export function searchParams(f: SearchFilters): Record<string, string | undefined> {
  return {
    q: f.q || undefined,
    kind: !f.kinds?.length ? "all" : f.kinds.join(",") === STORY_KINDS.join(",") ? undefined : f.kinds.join(","),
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
  return found.filter((c): c is Named => !!c && c.weight >= 15 && !known.some((k) => k.code === c.code));
}

/** Titres proposés par un modèle plus gros ; sans réponse, la recherche se fait sans eux. */
async function recallTitles(q: string, signal?: AbortSignal): Promise<string[]> {
  try {
    const titles = extractJson(await ask({ task: "recall", q }, signal))?.titles;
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
        const match = ftsWords(g, false, true);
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
  // Vingt lignes éparpillées dans la base : chaque lecteur en prend une part.
  const facts = await fanOut<Memory>((part) => ({ sql: `SELECT * FROM story_memory WHERE rank IN (${placeholders(part.length)})`, params: part }), shortlist);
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
    const best = extractJson(answer)?.best;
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
  /** Le nom d'un personnage ou d'un auteur, et rien d'autre : sa fiche. */
  | { type: "creator"; code: string }
  | { type: "character"; code: string }
  /** `sure` : un seul numéro possible, autant l'ouvrir. `of` : la publication, demandée sans numéro. */
  | { type: "issues"; issues: IssueHit[]; what: string; sure: boolean; of?: PublicationHit }
  /** Un chiffre ou un classement, compté par le site (figures.ts). */
  | { type: "figure"; figure: Figure; resolved: Resolved }
) & {
  /** Trouvé sans l'assistant, qui ne répondait pas. */
  offline?: boolean;
  /** Un chiffre était demandé, que le site ne sait pas compter : voici les histoires. */
  uncounted?: boolean;
};

export const ANSWER_SIZE = 24;

/** La fiche de critères d'une question. Lève une erreur si l'assistant ne répond pas. */
export async function makePlan(q: string, signal?: AbortSignal): Promise<Plan> {
  const answer = await ask({ task: "plan", q }, signal);
  const raw = extractJson(answer);
  if (!raw) throw new Error("no plan");
  return readPlan(raw);
}

/** Une publication et rien d'autre à chercher : ses numéros. « Les plus longues histoires de Topolino » n'en est pas. */
const wantsIssues = (p: Plan) =>
  p.kind !== "stats" &&
  !p.characters.length && !p.creators.length && !p.plot.length && !p.title && !p.in.length && !p.notIn.length && !p.pagesMin && !p.pagesMax &&
  (p.kind === "issue" || (!p.types.some((k) => k !== "n" && k !== "k") && (!p.sort || p.sort === "date_desc" || p.sort === "date_asc")));

const HOW_MANY = /^\W*(?:how many|combien|wie viele|quant[ei]|cuant[ao]s|quant[ao]s|hoeveel)\b/;

/** Un numéro et le nom entier (ou le code) de son magazine : « PM 272 », « Topolino 3000 ». */
async function issueNamed(q: string): Promise<Answer | null> {
  const found = splitNumber(q);
  if (!found) return null;
  const typed = found.name.toLowerCase();
  const all = await publicationsByName(found.name, 40, false);
  // Le code ou le titre exact ; sinon le titre sans sa parenthèse (« Topolino (libretto) »).
  const exact = all.filter((p) => p.code.slice(3).toLowerCase() === typed || p.code.toLowerCase() === typed || sameTitle(p.title, found.name, false));
  const pubs = exact.length ? exact : all.filter((p) => sameTitle(p.title, found.name));
  if (!pubs.length) return null;
  const known = new Set(pubs.map((p) => p.code));
  const issues = (await issuesByName(found.name, found.number)).filter((i) => known.has(i.publicationcode));
  if (issues.length) {
    // « PM 272 » existe dans plusieurs pays : celui du visiteur.
    const mine = issues.filter((i) => i.publicationcode.startsWith(`${homeCountry()}/`));
    const [only] = mine.length === 1 ? mine : issues;
    return { type: "issues", issues: mine.length === 1 ? [only] : issues, what: q, sure: mine.length === 1 || issues.length === 1 };
  }
  // Une année après un nom de magazine : ses numéros de l'année.
  const year = /^(?:19|20)\d\d$/.test(found.number) ? Number(found.number) : null;
  if (year) {
    const list = await issuesOf(pubs[0].code, year);
    if (list.length) return { type: "issues", issues: list, what: pubs[0].title, sure: false, of: pubs[0] };
  }
  return pubs[0].issues >= 20 ? { type: "issues", issues: [], what: `${pubs[0].title} ${found.number}`, sure: false, of: pubs[0] } : null;
}

/** Où en est la réponse, pour le dire pendant l'attente. */
export type Stage = "reading" | "searching";

export async function answerQuestion(q: string, signal?: AbortSignal, onStage?: (stage: Stage) => void): Promise<Answer> {
  // Un code d'histoire, un titre de magazine et un numéro : lus sans assistant.
  if (/\d/.test(q) && q.split(/\s+/).length <= 7) {
    // Un nombre seul (« 1985 », « 80s ») est une année : la base a pourtant des codes de ce genre.
    const storycode = /\p{L}/u.test(q) && !/^\d+s$/i.test(q) ? await exactStoryCode(q) : null;
    if (storycode) return { type: "story", storycode };
    const issues = await issueNamed(q);
    if (issues) return issues;
  }
  // Un nom, un titre, « Don Rosa jamais publié en France » : le site sait lire cela tout seul,
  // tout de suite, et la question ne part nulle part. Une phrase de sept mots ou plus que le site ne
  // comprend pas part à l'IA sans attendre de savoir si c'était un titre.
  const page = await exactPage(q);
  if (page) return page;
  const titled = exactTitle(q);
  titled.catch(() => {});
  const alone = await answerAlone(q, true);
  if (alone) return alone;
  // Une longue phrase est sans doute un souvenir : les critères et les titres se demandent en même
  // temps, et pendant qu'on vérifie qu'elle n'est pas un titre entier. Une seule attente au lieu de trois.
  const long = q.split(/\s+/).length >= 7;
  const early = long ? recallTitles(q, signal) : null;
  const asked = long ? makePlan(q, signal) : null;
  early?.catch(() => {});
  asked?.catch(() => {});
  const title = await titled;
  if (title) return title;
  const plan = await (asked ?? makePlan(q, signal));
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
  if (plan.kind === "stats") {
    // « Combien d'histoires a écrites Martina ? » veut un nombre, pas le classement de ses confrères.
    if (HOW_MANY.test(norm(q)) && plan.creators.length && (plan.by === "artist" || plan.by === "writer" || plan.by === "creator")) plan.by = null;
    const [pub] = publication ? await publicationsByName(publication, 1) : [];
    const resolved = await resolvePlan(plan, q);
    if (plan.uncountable) return { ...(await searchAnswer(resolved)), uncounted: true };
    // Un nom inconnu fausserait le compte : mieux vaut ne rien dire que dire un chiffre faux.
    if (!plan.by && !publication && (plan.count === "stories" || plan.count === "covers")) {
      // « Combien de… » : le nombre est en tête de la liste, avec les histoires pour preuve.
      if (plan.count === "covers") resolved.filters.kinds = ["c"];
      if (!hasCriteria({ ...resolved.filters, kinds: [] }) && !resolved.unknown.length) {
        // « Combien d'histoires dans la base ? »
        const { stats } = await dbInfo();
        const n = plan.count === "covers" ? stats.covers : stats.stories + stats.strips;
        return { type: "figure", figure: { what: plan.count, by: null, rows: [{ label: "", n }] }, resolved };
      }
      return searchAnswer(resolved);
    }
    const found = resolved.unknown.length || (publication && !pub) ? null : await figure(plan, resolved.filters, pub);
    if (found) return { type: "figure", figure: found, resolved };
    if (publication) resolved.unknown.push(publication);
    return { ...(await searchAnswer(resolved)), uncounted: !resolved.unknown.length };
  }
  // La recherche d'histoires ne sait pas se limiter à une publication : on le dit.
  if (publication) plan.dropped.push(publication);
  const resolved = await resolvePlan(plan, q);
  if (plan.plot.length && (!plan.types.length || plan.types.some((k) => k === "n" || k === "k"))) {
    const found = await rememberStory(q, plan, resolved, early ?? recallTitles(q, signal), signal);
    if (found.sids.length) return { type: "memory", resolved, ...found };
  }
  return searchAnswer(resolved);
}

/** « Jamais publié en France », « unpublished in Italy »… */
const NEVER_WORDS = /^(?:jamais|inedit\w*|never|unpublished|nie|niemals|unveroffentlicht\w*|mai|nunca|nooit|ongepubliceerd\w*)$/;
/** « mai » ne veut dire « jamais » qu'en italien : en français et en allemand, c'est un mois. */
const isNever = (w: string) => NEVER_WORDS.test(w) && (w !== "mai" || dataLanguages()[0] === "it");
/** Petits mots, selon la langue du site : « no » nie en espagnol, « of » et « o » veulent dire « ou » ailleurs. */
const isSmall = (w: string) => {
  const [lang] = dataLanguages();
  if (w === "o" || w === "no") return lang === "pt-br";
  if (w === "of") return lang !== "nl";
  return SMALL.test(w);
};
const AND = /^(?:et|and|und|e|y|en|&)$/;
/** Les héros qu'on tape sans majuscule. Les autres noms communs (« tigre », « lapin ») n'en sont pas. */
const HEROES = new Set(
  ("donald mickey minnie daisy picsou scrooge paperone dagobert gilito patinhas topolino paperino paperina paperoga paperinik fantomiald phantomias " +
    "peninha margarida huguinho dingo goofy pippo pateta pluto gontran gladstone gastone gustav popop fethry gripsou rapetou rapetous bassotti panzerknacker " +
    "trouvetou dusentrieb gyro archimede pardal clarabelle micky klarabella gundel phantomias duesentrieb dussel").split(" "),
);
/** Un pays n'est un critère que si la question parle de parution : « Island in the Sky » n'est pas l'Islande. */
const PRINTED = /\b(?:publi|unpubli|paru|inedit|edite|print|erschien|veroffentlich|unveroffentlich|pubblic|uscit|uitgeg|versche|ongepubli)/;
/** Mots qui tournent autour d'une question sans rien raconter. */
const FILLER = /^(?:publi\w*|unpubli\w*|print\w*|parue?s?|pubblic\w*|veroffent\w*|unveroffent\w*|erschien\w*|verschen\w*|jamais|never|nunca|nooit|niemals|inedit\w*|histoires?|stor(?:y|ies|ia|ie)|comics?|geschichten?|historias?|verhalen|toutes?|avec|with|from|dans|quelles?|which|what|welche\w*|cuales|quali|show|liste?|tutte|alle|todas)$/;
const DRAWN = /^(?:dessine\w*|drawn|gezeichnet\w*|disegnat\w*|dibujad\w*|desenhad\w*|getekend\w*)$/;
const WRITTEN = /^(?:ecrit\w*|scenaris\w*|written|geschrieben\w*|scritt\w*|escrit\w*|geschreven\w*)$/;
const COVERS = /^(?:couvertures?|covers?|titelbild\w*|copertin[ae]|portadas?|capas?|omslag\w*)$/;
/** Ce qui précède un nom de famille seul : « histoires de Barks », « stories by Rosa ». */
const BY = /^(?:de|d|par|by|von|vom|di|da|del|van|door|por|of|av|af)$/;
const SHORT_COUNTRY: Record<string, string> = { US: "us", USA: "us", UK: "uk", GB: "uk" };

/**
 * Ce que le site lit sans assistant : le numéro, les noms de personnages, d'auteurs et de pays
 * que la base reconnaît, les années. null si rien n'est reconnu.
 *
 * `sure` : ne répondre que si chaque mot a été compris. Sinon (l'assistant est en panne), les
 * mots qui restent se cherchent dans les résumés.
 */
export async function answerAlone(q: string, sure = false): Promise<Answer | null> {
  const issues = sure ? [] : await issuesIn(q);
  if (issues.length) return { type: "issues", issues, what: q, sure: issues.length === 1, offline: true };
  const words = q.split(/[^\p{L}\p{N}'’.-]+/u).map((w) => w.replace(/^(?:l|d)['’]|[.'’-]+$/giu, "")).filter(Boolean).slice(0, 24);
  if (sure && words.length > 14) return null;
  const plain = words.map((w) => nameKey(w));
  const spoken = (at: number) => FILLER.test(plain[at]) || isSmall(plain[at]) || DRAWN.test(plain[at]) || WRITTEN.test(plain[at]) || COVERS.test(plain[at]);
  const spans: { at: number; size: number; key: string }[] = [];
  for (let size = Math.min(4, words.length); size >= 1; size--) {
    for (let at = 0; at + size <= words.length; at++) {
      const text = words.slice(at, at + size).join(" ");
      if (size > 1 || (/^\p{L}{4,}/u.test(text) && !MONTHS.has(plain[at]) && !spoken(at))) spans.push({ at, size, key: nameKey(text) });
    }
  }
  const printed = PRINTED.test(norm(q));
  const [found, countries] = await Promise.all([
    spans.length
      ? rows<Named & { norm: string; kind: "c" | "p" }>(
          `SELECT norm, kind, code, name, weight FROM name_index WHERE norm IN (${placeholders(spans.length)}) AND weight >= 20 AND ${REAL_NAME} ORDER BY weight DESC`,
          spans.map((x) => x.key),
        )
      : [],
    printed ? rows<{ code: string; name: string }>("SELECT code, name FROM country_name WHERE lang IN (?, 'en')", dataLanguages().slice(0, 1)) : [],
  ]);
  const taken = new Set<number>();
  const places: { at: number; code: string }[] = [];
  const who = { filters: {}, characters: [] as Named[], creators: [] as (Named & { role: "any" | "write" | "draw"; at: number })[], unknown: [] as string[] };
  const bySurname = new Set<string>();
  const role = plain.some((w) => DRAWN.test(w)) ? (plain.some((w) => WRITTEN.test(w)) ? "any" : "draw") : plain.some((w) => WRITTEN.test(w)) ? "write" : "any";
  for (const { at, size, key } of spans) {
    const cells = Array.from({ length: size }, (_, i) => at + i);
    if (cells.some((i) => taken.has(i))) continue;
    const country = countries.find((x) => nameKey(x.name) === key);
    // « Berg », « Ring », « Winter » sont des mots avant d'être des noms de famille.
    const surname = (x: { kind: string; name: string; weight: number }) => x.kind === "p" && size === 1 && nameKey(x.name) !== key;
    // Un mot seul (« Natale », « la sorcière ») n'est un héros que s'il est connu : c'est peut-être un
    // nom commun. En allemand, la majuscule n'y change rien.
    const telling = cells.filter((i) => !isSmall(plain[i]));
    const common = telling.length === 1 && (!/^\p{Lu}/u.test(words[telling[0]]) || dataLanguages()[0] === "de");
    const known = (x: Named & { kind: string }) => telling.length > 1 || HEROES.has(plain[telling[0]] ?? "") || (x.kind === "p" && surname(x)) || (!common && (!sure || x.weight >= 1000));
    // « Barks et Rosa » : après un auteur, un second.
    const paired = AND.test(plain[at - 1] ?? "") && who.creators.some((c) => c.at === at - 2);
    const hit = found.find((x) => x.norm === key && known(x) && (!surname(x) || BY.test(plain[at - 1] ?? "") || paired || (at === 0 && x.weight >= 1000)));
    if (!hit && !country) continue;
    cells.forEach((i) => taken.add(i));
    if (country) {
      places.push({ at, code: country.code });
      continue;
    }
    const { code, name, weight, kind } = hit!;
    if (kind === "p") {
      if (surname(hit!)) bySurname.add(code);
      if (!who.creators.some((x) => x.code === code)) who.creators.push({ code, name, weight, role, at: at + size - 1 });
    } else who.characters.push(...(DUOS[code] ?? [{ code, name, weight }]).filter((c) => !who.characters.some((x) => x.code === c.code)));
  }
  words.forEach((w, at) => {
    if (!printed || taken.has(at) || !SHORT_COUNTRY[w]) return;
    taken.add(at);
    places.push({ at, code: SHORT_COUNTRY[w] });
  });
  // Les pays nommés après « jamais » sont exclus ; s'il n'y en a pas après, il porte sur le précédent
  // (« nie in Deutschland erschienen », « in Italia mai pubblicate »).
  const never = plain.findIndex(isNever);
  const after = places.filter((x) => x.at > never);
  const excluded = never < 0 ? [] : after.length ? after : places.slice(-1);
  const included = places.filter((x) => !excluded.includes(x));
  const codes = (list: typeof places) => [...new Set(list.map((x) => x.code))].join(",") || undefined;
  // « en 1950 », « entre 1950 et 1960 ».
  // « from 1950 » veut dire « depuis » : pas cette année-là seulement.
  const years = words.flatMap((w, i) => (/^(?:19|20)\d\d$/.test(w) && !(sure && plain[i - 1] === "from") ? [taken.add(i) && w] : [])).sort();
  if (never >= 0 && !places.length) who.unknown.push(words.slice(never).join(" "));
  if (sure) {
    const understood = plain.every((w, i) => taken.has(i) || spoken(i) || isNever(w));
    // Deux métiers, deux auteurs : à qui le dessin, à qui le scénario ? Deux genres d'œuvres ? Deux verbes
    // de parution et deux pays (« jamais en France, publié en Italie ») ? L'IA lit mieux que ces règles.
    const mixed =
      (plain.some((w) => DRAWN.test(w)) && plain.some((w) => WRITTEN.test(w))) ||
      (plain.some((w) => COVERS.test(w)) && plain.some((w) => /^(?:histoires?|stor|geschicht|historia|verhal)/.test(w))) ||
      (never >= 0 && places.length > 1 && plain.filter((w) => PRINTED.test(w)).length > 1);
    if (!who.characters.length && !who.creators.length) return null;
    if (!understood || mixed || who.unknown.length) return null;
  }
  const resolve = (creators: typeof who.creators): Resolved => ({
    ...who,
    creators,
    filters: {
      kinds: plain.some((w, i) => !taken.has(i) && COVERS.test(w)) ? ["c"] : STORY_KINDS,
      sort: "pubs",
      characters: who.characters.map((c) => c.code),
      creators: creators.map((c) => ({ code: c.code, role: c.role })),
      publishedIn: codes(included),
      notPublishedIn: codes(excluded),
      from: years[0],
      to: years.at(-1),
    },
  });
  if (sure) {
    // Tout est compris, ou rien : un critère laissé tomber en silence donnerait une réponse fausse.
    const answer = await searchAnswer(resolve(who.creators));
    return answer.type === "stories" && answer.total ? answer : null;
  }
  const rest = words.filter((w, i) => !taken.has(i) && w.length >= 4 && !spoken(i));
  // Un bout de titre (« le cœur de picsou ») : les titres qui portent tous ces mots.
  if (rest.length) {
    const titles = await titlesWith(q);
    if (titles) return { ...titles, offline: true };
  }
  // Tel quel, puis sans les noms de famille seuls si rien ne correspond.
  for (const creators of [who.creators, who.creators.filter((c) => !bySurname.has(c.code))]) {
    if (!who.characters.length && !creators.length && !places.length && !years.length) continue;
    const resolved = resolve(creators);
    const lost = who.creators.filter((c) => !creators.includes(c)).map((c) => c.name);
    if (rest.length >= 2) {
      const story = await rememberStory(rest.join(" "), readPlan({ plot: rest, from: years[0], to: years.at(-1) }), resolved, null);
      if (story.sids.length) return { type: "memory", resolved: { ...resolved, unknown: lost }, ...story, offline: true };
    }
    // Ce qui n'a pas servi se dit.
    const answer = await searchAnswer({ ...resolved, unknown: [...resolved.unknown, ...rest, ...lost] });
    if (answer.type === "stories" && answer.total) return { ...answer, offline: true };
    if (!bySurname.size) return null;
  }
  return null;
}

/** Les histoires dont un titre porte tous les mots de la question. null s'il n'y en a pas. */
async function titlesWith(q: string): Promise<Extract<Answer, { type: "stories" }> | null> {
  const filters: SearchFilters = { q, kinds: [], sort: "pubs" };
  const page = await searchStories(filters, 0, ANSWER_SIZE);
  if (!page.total) return null;
  return { type: "stories", filters, resolved: { filters, characters: [], creators: [], unknown: [] }, ...page };
}

/** En dessous, un homonyme obscur ne passe pas devant une histoire du même titre (« Mary Poppins »). */
const WELL_KNOWN = 300;
const HARDLY_KNOWN = 30;

/** « Picsou », « Barks », « Picsou Magazine » : un nom et rien d'autre. S'il désigne deux fiches, on ne choisit pas. */
async function exactPage(q: string): Promise<Answer | null> {
  if (q.split(/\s+/).length > 5) return null;
  const [{ characters, people }, [of]] = await Promise.all([namedExactly(q), publicationsByName(q, 1, false)]);
  // Trois albums intitulés « Carl Barks » ou « La jeunesse de Picsou » ne sont pas ce qu'on cherche.
  const magazine = of && of.issues >= 20 && sameTitle(of.title, q) ? of : null;
  if (characters.length + people.length + (magazine ? 1 : 0) !== 1) return null;
  if (magazine) return { type: "issues", issues: await issuesOf(magazine.code, null), what: magazine.title, sure: false, of: magazine };
  const [found] = [...people, ...characters];
  if (found.weight < WELL_KNOWN) {
    const title = await exactTitle(q);
    if (title || found.weight < HARDLY_KNOWN) return title;
  }
  return people.length ? { type: "creator", code: found.code } : { type: "character", code: found.code };
}

/** Un titre tapé tel quel, dans n'importe quelle langue : ces histoires-là d'abord. */
async function exactTitle(q: string): Promise<Answer | null> {
  const words = nameKey(q).split(" ");
  // Les mots courants (« le », « du ») sont dans des dizaines de milliers de titres : on cherche
  // avec les autres, puis on compare le titre entier.
  const telling = ftsWords(q, false);
  // « Histoire de pirates » est un titre, mais surtout une demande.
  if (words.length < 2 || !telling || /^(?:histoires?|stor(?:y|ies|ia|ie)|geschichten?|historias?|verhal\w*)$/.test(words[0])) return null;
  // Quatre mots longs suffisent à trouver un long titre, et chacun coûte une lecture ; les noms des
  // héros, partout, sont les plus lourds à lire et n'aident pas.
  const all = telling.split(" ");
  const rare = all.filter((w) => !HEROES.has(w.slice(1, -1))).sort((a, b) => b.length - a.length).slice(0, 4);
  const likely = await rows<{ sid: number }>(
    `SELECT r.sid FROM (SELECT rowid FROM fts_story WHERE fts_story MATCH ? ORDER BY rowid LIMIT 15) t
     JOIN story_rank r ON r.rank = t.rowid ORDER BY t.rowid`,
    [all.length > 4 && rare.length > 2 ? rare.join(" ") : telling],
  );
  if (!likely.length) return null;
  const sids = likely.map((x) => x.sid);
  const titles = await rows<{ sid: number; title: string | null }>(
    `SELECT sid, title FROM story_title WHERE sid IN (${placeholders(sids.length)}) UNION ALL SELECT sid, title FROM story WHERE sid IN (${placeholders(sids.length)})`,
    [...sids, ...sids],
  );
  const key = words.join(" ");
  const same = new Set(titles.filter((x) => nameKey(x.title ?? "") === key).map((x) => x.sid));
  // Trois mots à la suite dans un titre ne sont pas un hasard, même s'il en manque la fin.
  const within = new Set(words.length < 3 || telling.split(" ").length < 2 ? [] : titles.filter((x) => nameKey(x.title ?? "").includes(key)).map((x) => x.sid));
  if (!same.size && !within.size) return null;
  const filters: SearchFilters = { q, kinds: [], sort: "pubs" };
  const page = await searchStories(filters, 0, ANSWER_SIZE);
  const first = sids.filter((sid) => (same.size ? same : within).has(sid));
  return {
    type: "stories",
    filters,
    resolved: { filters, characters: [], creators: [], unknown: [] },
    sids: [...first, ...page.sids.filter((sid) => !first.includes(sid))].slice(0, ANSWER_SIZE),
    total: Math.max(page.total, first.length),
    capped: page.capped,
  };
}

/** Les fiches dont la question est le nom, le surnom ou le nom de famille (« Picsou », « Barks »). */
export async function namedExactly(q: string): Promise<{ characters: Named[]; people: Named[] }> {
  const [character, person] = await Promise.all([bestExact("character", q), bestExact("person", q)]);
  // Un homonyme de trois histoires n'a rien à faire à côté d'Oncle Picsou.
  const most = Math.max(character?.weight ?? 0, person?.weight ?? 0);
  const keep = (x: Named | null) => (x && x.weight > 0 && x.weight * 20 >= most ? [x] : []);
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
