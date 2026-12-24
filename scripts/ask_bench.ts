/**
 * Banc d'essai de l'assistant (cf. ask_bench.config.ts) : 68 questions dont la bonne réponse
 * est connue. « réglage » a servi à écrire les consignes ; « contrôle » n'y a pas servi, et
 * c'est son résultat qui compte. Une question est réussie quand :
 *   - liste     : au moins 90 % des histoires rendues sont justes, et il n'en manque pas ;
 *   - souvenir  : l'histoire décrite est dans les trois premières ;
 *   - numéro    : le bon numéro est en tête ;
 *   - chiffres  : le bon nom ou le bon nombre en première ligne (ou dans la ligne `row`), d'après
 *                 une requête de référence écrite à la main.
 */
import { expect, test, vi } from "vitest";
import { rows } from "./ask_bench.db";

vi.mock("../src/i18n", () => ({ default: { t: (key: string) => key, language: "fr", resolvedLanguage: "fr" } }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
const URL_ = process.env.ASK_URL ?? "https://inducksbutbetter-demo.pages.dev/api/ask";
const real = globalThis.fetch;
const used = new Map<string, number>();
vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
  if (!String(url).endsWith("/api/ask")) throw new Error("service extérieur coupé pendant l'essai");
  // ASK_OFF=1 : seulement les questions que le site lit tout seul ; les autres sont laissées de côté.
  if (process.env.ASK_OFF) throw new Error("laissée à l'IA");
  const asked = JSON.parse(String(init.body)) as { task: string };
  // ASK_MODEL=modèle pour toutes les tâches, ou ASK_MODEL=plan:modèle pour une seule.
  const [task, model] = /^(plan|recall|pick):/.test(process.env.ASK_MODEL ?? "") ? process.env.ASK_MODEL!.split(/:(.*)/) : [asked.task, process.env.ASK_MODEL];
  const body = { ...asked, model: task === asked.task ? model : undefined };
  const res = await real(URL_, { ...init, body: JSON.stringify(body) });
  const copy = (await res.clone().json().catch(() => ({}))) as { model?: string; error?: string };
  const name = copy.model ?? `erreur ${res.status} ${copy.error ?? ""}`.slice(0, 160);
  used.set(name, (used.get(name) ?? 0) + 1);
  return res;
});

const by = (code: string, roles = "pwai") => `SELECT sid FROM person_story WHERE code='${code}' AND roles GLOB '*[${roles}]*'`;
const cast = (code: string) => `SELECT sid FROM character_story WHERE code='${code}'`;
const inCountry = (cc: string) => `SELECT sid FROM story_country WHERE countrycode='${cc}'`;

type Case =
  | { q: string; where: string; top?: string }
  | { q: string; story: string[] }
  | { q: string; issue: string }
  | { q: string; stats: string; row?: string };

/** « Histoires » : histoires et strips. Une question qui dit « strips » ou « couvertures » ne veut qu'eux. */
const STORIES = "x.kind IN ('n','k')";
const topArtist = (code: string) =>
  `SELECT j.personcode FROM story_char c JOIN story x ON x.sid=c.sid JOIN story_job j ON j.sid=c.sid AND j.role='a' WHERE c.charactercode='${code}' AND ${STORIES} GROUP BY 1 ORDER BY COUNT(DISTINCT x.sid) DESC LIMIT 1`;

const TUNING: Case[] = [
  { q: "Les histoires de Don Rosa jamais publiées en France", where: `${STORIES} AND x.sid IN (${by("DR")}) AND x.sid NOT IN (${inCountry("fr")})` },
  { q: "les histoires de Carl Barks avec Géo Trouvetou", where: `${STORIES} AND x.sid IN (${by("CB")}) AND x.sid IN (${cast("GY")})` },
  { q: "histoires dessinées par Romano Scarpa dans les années 60", where: `${STORIES} AND x.sid IN (${by("RSc", "ai")}) AND x.date>='1960' AND x.date<'1970'` },
  { q: "première apparition de Miss Tick", where: `${STORIES} AND x.sid IN (${cast("MDS")}) AND x.date<>''`, top: "x.date, x.sid LIMIT 1" },
  { q: "les plus longues histoires de Cavazzano", where: `${STORIES} AND x.sid IN (${by("GCa")})`, top: "x.pages DESC LIMIT 10" },
  { q: "Which Carl Barks stories were reprinted the most?", where: `${STORIES} AND x.sid IN (${by("CB")})`, top: "x.pubs DESC LIMIT 10" },
  { q: "Floyd Gottfredson Mickey strips from the 1930s", where: `x.kind='k' AND x.sid IN (${by("FG")}) AND x.sid IN (${cast("MM")}) AND x.date>='1930' AND x.date<'1940'` },
  { q: "storie con Eta Beta pubblicate prima del 1960", where: `${STORIES} AND x.sid IN (${cast("EB")}) AND x.date<'1960'` },
  { q: "couvertures dessinées par Marco Rota", where: `x.kind='c' AND x.sid IN (${by("MRt", "ai")})` },
  { q: "histoires courtes de William Van Horn, moins de 5 pages", where: `${STORIES} AND x.sid IN (${by("WVH")}) AND x.pages<=5` },
  { q: "Geschichten mit Donald, Dagobert und Gustav Gans von Vicar", where: `${STORIES} AND x.sid IN (${by("VR")}) AND x.sid IN (${cast("DD")}) AND x.sid IN (${cast("US")}) AND x.sid IN (${cast("GL")})` },
  { q: "Paul Murry avec le Fantôme noir", where: `${STORIES} AND x.sid IN (${by("PM")}) AND x.sid IN (${cast("PB")})` },
  { q: "histoires écrites par Tito Faraci et dessinées par Cavazzano", where: `${STORIES} AND x.sid IN (${by("TFa", "pw")}) AND x.sid IN (${by("GCa", "ai")})` },
  { q: "l'histoire où Donald va chercher des œufs carrés dans les Andes", story: ["W OS  223-02"] },
  { q: "l'histoire où Picsou retourne au Klondike retrouver Goldie", story: ["W OS  456-02"] },
  { q: "une histoire où Miss Tick vole le sou fétiche avec une bombe foof", story: ["W US   36-01"] },
  { q: "Scrooge goes to a valley in Tibet where bottle caps become money", story: ["W US    6-02"] },
  { q: "Donald trouve la pierre philosophale en Crète avec Picsou", story: ["W US   10-02"] },
  { q: "Donald takes every decision by flipping a coin (flipism)", story: ["W WDC 149-01"] },
  { q: "Picsou découvre l'Atlantide en cherchant une pièce de monnaie rare", story: ["W US    5-02"] },
  { q: "un lemming avale la clé du coffre de Picsou", story: ["W US    9-02"] },
  { q: "the duck story about the golden helmet and who owns North America", story: ["W OS  408-02"] },
  { q: "Picsou Magazine 300", issue: "fr/PM  300" },
  { q: "Topolino numero 1500", issue: "it/TL 1500" },
  { q: "les dix personnages les plus fréquents chez Carl Barks", stats: "DD" },
  { q: "quel pays a publié le plus de numéros ?", stats: "39748" },
  { q: "combien d'histoires Don Rosa a-t-il dessinées ?", stats: "SELECT COUNT(DISTINCT x.sid) FROM story x JOIN story_job j ON j.sid=x.sid WHERE j.personcode='DR' AND j.role='a' AND x.kind IN ('n','k')" },
  { q: "qui a dessiné le plus d'histoires avec Géo Trouvetou ?", stats: topArtist("GY") },
  { q: "How many stories were first published each year in Italy?", stats: "SELECT COUNT(*) FROM story_country c JOIN story x ON x.sid=c.sid WHERE c.countrycode='it' AND c.first LIKE '1990%' AND x.kind IN ('n','k')", row: "1990" },
  { q: "avec qui Cavazzano a-t-il le plus travaillé ?", stats: "SELECT j.personcode FROM story_job j JOIN story x ON x.sid=j.sid WHERE x.kind IN ('n','k') AND j.role<>'r' AND j.personcode NOT IN ('GCa','?','-') AND x.sid IN (SELECT sid FROM story_job WHERE personcode='GCa' AND role<>'r') GROUP BY 1 ORDER BY COUNT(DISTINCT x.sid) DESC LIMIT 1" },
];

const CONTROL: Case[] = [
  { q: "Quelles histoires de Vicar sont parues au Brésil mais jamais en France ?", where: `${STORIES} AND x.sid IN (${by("VR")}) AND x.sid IN (${inCountry("br")}) AND x.sid NOT IN (${inCountry("fr")})` },
  { q: "Donald Duck strips drawn by Al Taliaferro before 1940", where: `x.kind='k' AND x.sid IN (${by("AT", "ai")}) AND x.sid IN (${cast("DD")}) AND x.date<'1940'` },
  { q: "tutte le storie scritte da Guido Martina con Paperinik", where: `${STORIES} AND x.sid IN (${by("GMa", "pw")}) AND x.sid IN (${cast("PK")})` },
  { q: "les histoires d'une seule page de Barks avec Picsou", where: `${STORIES} AND x.sid IN (${by("CB")}) AND x.sid IN (${cast("US")}) AND x.pages=1` },
  { q: "Geschichten von Don Rosa mit Gundel Gaukeley", where: `${STORIES} AND x.sid IN (${by("DR")}) AND x.sid IN (${cast("MDS")})` },
  { q: "les histoires les plus publiées avec Fantomiald", where: `${STORIES} AND x.sid IN (${cast("PK")})`, top: "x.pubs DESC LIMIT 10" },
  { q: "verhalen getekend door Daan Jippes uit de jaren 90", where: `${STORIES} AND x.sid IN (${by("DJi", "ai")}) AND x.date>='1990' AND x.date<'2000'` },
  { q: "où est apparu Gripsou pour la première fois ?", where: `${STORIES} AND x.sid IN (${cast("FLG")}) AND x.date<>''`, top: "x.date, x.sid LIMIT 1" },
  { q: "Donald voit à quoi ressemblerait Donaldville s'il n'était jamais né", story: ["D 93574"] },
  { q: "Miss Tick change la gravité et Picsou et Donald tombent sur le côté", story: ["D 96001"] },
  { q: "les Rapetou ont un rayon qui supprime la friction", story: ["AR 106"] },
  { q: "earthquakes caused by round creatures living underground who hold a contest", story: ["W US   13-02"] },
  { q: "de minuscules canards venus de l'espace veulent acheter du grain à Picsou", story: ["W US   65-01", "W US   65-00"] },
  { q: "Scrooge and Flintheart compete over who has the biggest ball of string", story: ["W US   15-02"] },
  { q: "un solvant universel creuse un trou jusqu'au centre de la Terre", story: ["D 94066", "D 94066A"] },
  { q: "la première histoire de Picsou, avec un ours dans un chalet à Noël", story: ["W OS  178-02", "W OS  178-00"] },
  { q: "Donald et ses neveux se retrouvent dans l'ancienne Californie après un accident de voiture", story: ["W OS  328-02", "W OS  328-00"] },
  { q: "Lustiges Taschenbuch 100", issue: "de/LTB 100" },
  { q: "le tout premier numéro du Journal de Mickey de 1952", issue: "fr/JM    1" },
  { q: "Uncle Scrooge #285", issue: "us/US  285" },
  { q: "quel dessinateur a le plus dessiné Miss Tick ?", stats: topArtist("MDS") },
  { q: "How many issues were published in Italy in 1990?", stats: "SELECT COUNT(*) FROM issue WHERE countrycode='it' AND date LIKE '1990%'" },
  { q: "how many stories did Rodolfo Cimino write?", stats: "SELECT COUNT(DISTINCT x.sid) FROM story x JOIN story_job j ON j.sid=x.sid WHERE j.personcode='RCi' AND j.role IN ('p','w') AND x.kind IN ('n','k')" },
  { q: "quali personaggi compaiono di più nelle storie di Romano Scarpa?", stats: "SELECT c.charactercode FROM story_char c JOIN story x ON x.sid=c.sid WHERE x.kind IN ('n','k') AND x.sid IN (SELECT sid FROM story_job WHERE personcode='RSc' AND role<>'r') GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 1" },
];

/** Écrites après les dernières corrections, et posées une seule fois avant d'être publiées ici. */
const FRESH: Case[] = [
  { q: "les histoires de Marco Rota avec Picsou jamais parues en France", where: `${STORIES} AND x.sid IN (${by("MRt")}) AND x.sid IN (${cast("US")}) AND x.sid NOT IN (${inCountry("fr")})` },
  { q: "storie disegnate da Massimo De Vita con Topolino negli anni 80", where: `${STORIES} AND x.sid IN (${by("MDV", "ai")}) AND x.sid IN (${cast("MM")}) AND x.date>='1980' AND x.date<'1990'` },
  { q: "couvertures dessinées par Don Rosa", where: `x.kind='c' AND x.sid IN (${by("DR", "ai")})` },
  { q: "les histoires les plus publiées avec Tic et Tac", where: `${STORIES} AND x.sid IN (${cast("Chip")}) AND x.sid IN (${cast("Dale")})`, top: "x.pubs DESC, x.sid LIMIT 10" },
  { q: "Daniel Branca stories longer than 20 pages", where: `${STORIES} AND x.sid IN (${by("DBr")}) AND x.pages>=20` },
  { q: "Picsou cherche le trésor de ses ancêtres dans un vieux château hanté en Écosse", story: ["W OS  189-02"] },
  { q: "Donald makes rain for the farmers and causes an ice storm", story: ["W WDC 156-01"] },
  { q: "Donald cherche un timbre très rare en Guyane britannique", story: ["W OS  422-02"] },
  { q: "Scrooge looks for the crown of Genghis Khan and meets the abominable snowman", story: ["W US   14-02"] },
  { q: "Donald und die Neffen geraten im Urlaub in einen Waldbrand", story: ["W VP    1-01"] },
  { q: "Almanacco Topolino 150", issue: "it/AT  150" },
  { q: "wer hat die meisten Geschichten mit Daniel Düsentrieb geschrieben?", stats: "LKn" },
  { q: "combien de couvertures Don Rosa a-t-il dessinées ?", stats: "SELECT COUNT(*) FROM person_story WHERE code='DR' AND kind='c' AND roles LIKE '%a%'" },
  { q: "quel pays a le plus de publications différentes ?", stats: "SELECT publications FROM country ORDER BY publications DESC LIMIT 1" },
];

async function grade(c: Case): Promise<{ ok: boolean; note: string }> {
  const { answerQuestion } = await import("../src/data/ask");
  const { hits } = await import("../src/data/search");
  const a = await answerQuestion(c.q);
  if ("stats" in c) {
    const want = c.stats.startsWith("SELECT") ? String(Object.values((await rows<Record<string, unknown>>(c.stats))[0])[0]) : c.stats;
    // Un nombre seul est en tête de la liste d'histoires ; sinon, la première ligne du classement.
    const line = a.type === "figure" ? (c.row ? a.figure.rows.find((x) => x.label === c.row) : a.figure.rows[0]) : null;
    const got = a.type === "stories" && !a.uncounted ? [String(a.total)] : line ? [String(line.n), decodeURIComponent(line.to?.split("/").pop() ?? "")] : [];
    return { ok: got.includes(want), note: `${a.type} ${got.join(", ") || "rien"} (attendu : ${want})` };
  }
  if ("issue" in c) return { ok: a.type === "issues" && a.issues[0]?.issuecode === c.issue, note: a.type === "issues" ? (a.issues[0]?.issuecode ?? "aucun") : a.type };
  if ("story" in c) {
    const sids = a.type === "memory" || a.type === "stories" ? a.sids : [];
    const codes = sids.length ? await rows<{ sid: number; storycode: string }>(`SELECT sid, storycode FROM story WHERE sid IN (${sids.join(",")})`) : [];
    const rank = sids.findIndex((s) => c.story.includes(codes.find((r) => r.sid === s)?.storycode ?? "")) + 1;
    return { ok: rank >= 1 && rank <= 3, note: `${a.type}, rang ${rank || "-"}` };
  }
  if (a.type !== "stories") return { ok: false, note: a.type };
  const gold = (await rows<{ sid: number }>(`SELECT x.sid FROM story_search x WHERE ${c.where}${c.top ? ` ORDER BY ${c.top}` : ""}`)).map((r) => r.sid);
  const all = async () => {
    const { withSql, params } = hits(a.filters);
    return (await rows<{ sid: number }>(`${withSql} SELECT sid FROM hits`, params)).map((x) => x.sid);
  };
  const got = c.top ? a.sids.slice(0, gold.length) : await all();
  const good = got.filter((s) => gold.includes(s)).length;
  const precision = got.length ? good / got.length : 0;
  const recall = gold.length ? good / gold.length : 0;
  return { ok: precision >= 0.9 && recall >= 0.9, note: `justes ${Math.round(100 * precision)} %, trouvées ${Math.round(100 * recall)} % de ${gold.length}` };
}

for (const [name, cases] of [["réglage", TUNING], ["contrôle", CONTROL], ["neuves", FRESH]] as const) {
  test(name, async () => {
    const lines: string[] = [];
    let ok = 0;
    let left = 0;
    const times: number[] = [];
    for (let i = 0; i < cases.length; i += 6) {
      await Promise.all(
        cases.slice(i, i + 6).map(async (c) => {
          const t = Date.now();
          const r = await grade(c).catch((e: unknown) => ({ ok: false, note: String(e).slice(0, 200) }));
          if (process.env.ASK_OFF && r.note.includes("laissée à l'IA")) return void left++;
          times.push(Date.now() - t);
          if (r.ok) ok++;
          lines.push(`${r.ok ? "  ok   " : "  RATÉ "} ${c.q}  (${r.note})`);
        }),
      );
    }
    times.sort((a, b) => a - b);
    process.stdout.write(`\n${name} : ${ok}/${cases.length - left}${left ? ` (${left} laissées à l'IA)` : ""}, temps médian ${times[times.length >> 1]} ms\n${lines.join("\n")}\n${JSON.stringify([...used])}\n`);
    if (!process.env.ASK_OFF) expect(ok).toBeGreaterThan(0);
  });
}
