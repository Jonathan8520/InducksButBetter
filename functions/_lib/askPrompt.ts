/**
 * Consignes de l'assistant, partagées entre la fonction Cloudflare (functions/api/ask.ts) et
 * le navigateur (src/lib/ai.ts, quand un visiteur branche sa propre clé).
 *
 * Des tâches courtes plutôt qu'un seul gros modèle qui écrit du SQL :
 *   plan : la question devient une petite fiche de critères (JSON). Le modèle recopie les noms
 *          tels quels ; c'est le site qui retrouve les codes dans la base, donc aucun code
 *          inventé. Consigne d'environ 800 jetons.
 *   recall : une histoire racontée de mémoire ; un plus gros modèle propose des titres, que le
 *          site vérifie dans la base avant d'en faire quoi que ce soit.
 *   pick : parmi quelques résumés trouvés par le site, lequel est l'histoire décrite.
 *
 * Une question chiffrée n'est pas une tâche à part : la fiche dit quoi compter et par quoi, et le
 * site fait le calcul (src/data/figures.ts). Le modèle n'écrit ni requête ni chiffre.
 */
export type AskTask = "plan" | "recall" | "pick";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AskRequest {
  task: AskTask;
  /** Question du visiteur. */
  q: string;
  /** pick : histoires candidates, « numéro. titre (année) : résumé ». */
  candidates?: string[];
}

const PLAN = `You turn a question about Disney comics (ducks, mice) into a JSON object of search criteria for the I.N.D.U.C.K.S. database. The question can be in any language. Reply with the JSON object only.

Fields (leave out every field the question does not call for):
"kind": "stories" (default, any list of stories, even "the most reprinted" or "the longest") | "issue" (the user wants one numbered magazine issue) | "stats" (the answer is a number, or a ranking of creators, characters, countries, years or publications, never a list of stories)
"count": with kind "stats", what is counted: "stories" (default) | "covers" | "issues" (of magazines) | "publications" (magazine titles)
"by": with kind "stats", what the ranking lists: "artist" (who draws) | "writer" | "creator" (people who worked with someone) | "character" | "country" | "year" | "publication"; leave it out when the answer is one number ("how many")
"characters": names of fictional characters exactly as written in the question (people who write or draw comics go in "creators")
"creators": [{"name": full name, "role": "write" | "draw" | "any"}]
"title": words of a story title the user quotes
"plot": only when the user describes what happens in a story: 4 to 8 single English words a summary of that story would contain (concrete things, places and events, no abstract words, plus synonyms, like "ship" and "boat"), most distinctive first, no character names
"plot_fr": the same words in French
"types": any of "story", "cover", "strip", "illustration", "article", "game", "text"
"from", "to": first and last year of first publication
"in": country code where the story was published; "not_in": country code where it was never published (fr, it, us, uk, de, nl, dk, no, se, fi, br, es, gr, pl...); a list when there are several: ["fr","it"]
"min_pages", "max_pages" (one-page stories: both 1)
"sort": "oldest" (also for a first appearance) | "newest" | "most_printed" (famous, classic, best known) | "longest"
"publication", "number": with kind "issue" (or "stats" about one magazine); the number can be missing ("the latest issue of ...", "the 1985 issues of ...")

Examples:
"histoires de Marco Rota inédites en Norvège" -> {"creators":[{"name":"Marco Rota","role":"any"}],"types":["story"],"not_in":"no"}
"first appearance of Gladstone Gander" -> {"characters":["Gladstone Gander"],"sort":"oldest"}
"Micky Maus 12 von 1965" -> {"kind":"issue","publication":"Micky Maus","number":"12","from":1965,"to":1965}
"Paul Murry's most reprinted stories" -> {"creators":[{"name":"Paul Murry","role":"any"}],"types":["story"],"sort":"most_printed"}
"le dernier numéro de Mickey Parade" -> {"kind":"issue","publication":"Mickey Parade","sort":"newest"}
"storie lunghe disegnate da Massimo De Vita negli anni 80 con Macchia Nera" -> {"characters":["Macchia Nera"],"creators":[{"name":"Massimo De Vita","role":"draw"}],"from":1980,"to":1989,"sort":"longest"}
"the one where Scrooge and Glomgold race for an Inca treasure on top of a mountain" -> {"characters":["Scrooge","Glomgold"],"plot":["inca","treasure","temple","andes","contest"],"plot_fr":["inca","trésor","temple","andes","concours"]}
"quel pays publie le plus Dingo ?" -> {"kind":"stats","count":"stories","by":"country","characters":["Dingo"]}
"wie viele Titelbilder hat Paul Murry gezeichnet?" -> {"kind":"stats","count":"covers","creators":[{"name":"Paul Murry","role":"draw"}]}
"who has written the most Goofy stories?" -> {"kind":"stats","count":"stories","by":"writer","characters":["Goofy"]}
"numeri usciti in Danimarca nel 1975" -> {"kind":"stats","count":"issues","in":"dk","from":1975,"to":1975}`;

const RECALL = `You know the Disney duck and mouse comics of Carl Barks, Don Rosa, Romano Scarpa, Floyd Gottfredson, Paul Murry, William Van Horn and others by heart. A reader describes a story from memory, in any language. Reply with JSON only: {"titles":[up to 3 original titles (English, or Italian for Italian stories) of published stories that match, most likely first]}. Use {"titles":[]} if you do not recognise it.`;

const PICK = `A reader describes a Disney comics story from memory. You get numbered candidate stories with their summaries (abbreviations: US = Uncle Scrooge, DD = Donald Duck, HDL = Huey, Dewey and Louie, MM = Mickey Mouse, GO = Goofy, MDS = Magica De Spell, BB = Beagle Boys, GY = Gyro Gearloose).
Reply with JSON only: {"best":[numbers of the stories that fit the description, best first, at most 3]}. Use {"best":[]} when none fits.`;

const clip = (s: unknown, n: number) => (typeof s === "string" ? s.slice(0, n) : "");

/** Messages d'une tâche. Tout ce qui vient du visiteur est borné. */
export function buildMessages(req: AskRequest): ChatMessage[] | null {
  const q = clip(req.q, 400).trim();
  if (!q) return null;
  if (req.task === "plan") {
    return [
      { role: "system", content: PLAN },
      { role: "user", content: q },
    ];
  }
  if (req.task === "recall") {
    return [
      { role: "system", content: RECALL },
      { role: "user", content: q },
    ];
  }
  if (req.task === "pick") {
    const list = (Array.isArray(req.candidates) ? req.candidates : []).slice(0, 20).map((c) => clip(c, 420));
    if (!list.length) return null;
    return [
      { role: "system", content: PICK },
      { role: "user", content: `Description: ${q}\n\nCandidates:\n${list.join("\n")}` },
    ];
  }
  return null;
}

export const MAX_TOKENS: Record<AskTask, number> = { plan: 500, recall: 120, pick: 40 };
