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
 *   sql  : seulement pour les questions de statistiques, que les critères ne savent pas dire.
 */
import { SCHEMA_DOC } from "./schemaDoc";

export type AskTask = "plan" | "recall" | "pick" | "sql";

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
  /** sql : codes déjà reconnus par le site, et essai précédent à corriger. */
  hints?: string;
  previous?: string;
  error?: string;
}

const PLAN = `You turn a question about Disney comics (ducks, mice) into a JSON object of search criteria for the I.N.D.U.C.K.S. database. The question can be in any language. Reply with the JSON object only.

Fields (leave out every field the question does not call for):
"kind": "stories" (default, any list of stories, even "the most reprinted" or "the longest") | "issue" (the user wants one numbered magazine issue) | "stats" (the answer is a number, or a ranking of creators, characters, countries, years or publications, never a list of stories)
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
"publication", "number": with kind "issue"; the number can be missing ("the latest issue of ...", "the 1985 issues of ...")

Examples:
"histoires de Marco Rota inédites en Norvège" -> {"creators":[{"name":"Marco Rota","role":"any"}],"types":["story"],"not_in":"no"}
"first appearance of Gladstone Gander" -> {"characters":["Gladstone Gander"],"sort":"oldest"}
"Micky Maus 12 von 1965" -> {"kind":"issue","publication":"Micky Maus","number":"12","from":1965,"to":1965}
"Paul Murry's most reprinted stories" -> {"creators":[{"name":"Paul Murry","role":"any"}],"types":["story"],"sort":"most_printed"}
"le dernier numéro de Mickey Parade" -> {"kind":"issue","publication":"Mickey Parade","sort":"newest"}
"storie lunghe disegnate da Massimo De Vita negli anni 80 con Macchia Nera" -> {"characters":["Macchia Nera"],"creators":[{"name":"Massimo De Vita","role":"draw"}],"from":1980,"to":1989,"sort":"longest"}
"the one where Scrooge and Glomgold race for an Inca treasure on top of a mountain" -> {"characters":["Scrooge","Glomgold"],"plot":["inca","treasure","temple","andes","contest"],"plot_fr":["inca","trésor","temple","andes","concours"]}
"quel pays publie le plus Dingo ?" -> {"kind":"stats","characters":["Dingo"]}`;

const RECALL = `You know the Disney duck and mouse comics of Carl Barks, Don Rosa, Romano Scarpa, Floyd Gottfredson, Paul Murry, William Van Horn and others by heart. A reader describes a story from memory, in any language. Reply with JSON only: {"titles":[up to 3 original titles (English, or Italian for Italian stories) of published stories that match, most likely first]}. Use {"titles":[]} if you do not recognise it.`;

const PICK = `A reader describes a Disney comics story from memory. You get numbered candidate stories with their summaries (abbreviations: US = Uncle Scrooge, DD = Donald Duck, HDL = Huey, Dewey and Louie, MM = Mickey Mouse, GO = Goofy, MDS = Magica De Spell, BB = Beagle Boys, GY = Gyro Gearloose).
Reply with JSON only: {"best":[numbers of the stories that fit the description, best first, at most 3]}. Use {"best":[]} when none fits.`;

const SQL = `You translate questions about Disney comics into ONE SQLite query for the I.N.D.U.C.K.S. database described below.

Rules:
- Reply with the SQL only, inside one \`\`\`sql block. No explanation.
- Read-only: a single SELECT (WITH allowed). Always end with LIMIT (<= 200) unless the query aggregates to few rows.
- Use the codes given after the question. For any other name, find the code with: SELECT key FROM fts_person WHERE fts_person MATCH '"don rosa"' (lower-case, no accents); fts_character works the same way and covers names in every language.
- Countries are lower-case ISO codes (fr, it, us, de, nl, dk, no, se, fi, br, es…), except uk for the United Kingdom.
- Prefer the clustered tables: person_story for stories of a creator, character_story for stories of a character, story_country for countries, story_pub for printings, toc for issue contents.
- Top lists are precomputed: read them, never recount. character_top.code is a CHARACTER code, person_top.code is a PERSON code.
  Who drew most stories with character DU: SELECT p.name, t.other AS personcode, t.total AS stories FROM character_top t JOIN person_label p ON p.code = t.other WHERE t.code = 'DU' AND t.kind = 'artist' ORDER BY t.rank LIMIT 20 (who wrote most: kind 'writer').
  Characters seen most with character DU: SELECT c.name, t.other AS charactercode, t.total AS stories FROM character_top t JOIN character_label c ON c.code = t.other AND c.lang = '' WHERE t.code = 'DU' AND t.kind = 'co' ORDER BY t.rank LIMIT 20.
  Characters most used by person PM: SELECT c.name, t.other AS charactercode, t.total AS stories FROM person_top t JOIN character_label c ON c.code = t.other AND c.lang = '' WHERE t.code = 'PM' AND t.kind = 'character' ORDER BY t.rank LIMIT 20.
  People who worked most with person PM: SELECT p.name, t.other AS personcode, t.total AS stories FROM person_top t JOIN person_label p ON p.code = t.other WHERE t.code = 'PM' AND t.kind = 'co' ORDER BY t.rank LIMIT 20.
- How many stories person PM drew: SELECT COUNT(*) AS stories FROM person_story WHERE code = 'PM' AND roles LIKE '%a%' AND kind IN ('n', 'k'). Wrote: roles LIKE '%w%'. "Stories" means kind n and k; covers are kind c.
- Per year: GROUP BY substr(date, 1, 4), keeping dates that start with a digit. Never use strftime. Stories printed for the first time in a country, per year: SELECT substr(first, 1, 4) AS year, COUNT(*) AS stories FROM story_country WHERE countrycode = 'dk' AND first GLOB '[0-9]*' GROUP BY 1 ORDER BY 1, never joined with story (too slow).
- For "who most" or "which most", return the first 20 rows with the figure, best first, not only one row.
- The database is read over the network page by page: every scanned row costs time. story.pubs (number of printings) and story.countries are precomputed: use them, never COUNT over story_pub for that.
- Name the columns with these words when they fit: name, title, date, year, stories, issues, printings, countries, pages, total. For a list of stories, issues, publications, people or characters, always select its code column too, named storycode, issuecode, publicationcode, personcode or charactercode: the site turns those into links.
- story.date and issue.date are text 'YYYY-MM-DD' with variable precision: compare with prefixes, e.g. date >= '1950' AND date < '1960'.

Schema:
${SCHEMA_DOC}`;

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
  if (req.task === "sql") {
    const hints = clip(req.hints, 800);
    const messages: ChatMessage[] = [
      { role: "system", content: SQL },
      { role: "user", content: hints ? `${q}\n\nKnown codes: ${hints}` : q },
    ];
    if (req.previous && req.error) {
      messages.push(
        { role: "assistant", content: "```sql\n" + clip(req.previous, 3000) + "\n```" },
        { role: "user", content: `SQLite error: ${clip(req.error, 300)}\nFix the query. Reply with SQL only.` },
      );
    }
    return messages;
  }
  return null;
}

export const MAX_TOKENS: Record<AskTask, number> = { plan: 500, recall: 120, pick: 40, sql: 600 };
