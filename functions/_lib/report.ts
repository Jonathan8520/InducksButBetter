/**
 * Un message de visiteur devient une issue GitHub : ce qui se vérifie et s'écrit, sans réseau.
 *
 * Le même service sert aux deux sites. Le site se lit dans l'en-tête Origin, que le navigateur pose
 * lui-même, et chaque message va dans le dépôt de son site.
 */
export interface Site {
  origin: string;
  /** Adresse du site : une page d'ailleurs n'est pas recopiée. */
  home: string;
  repo: string;
}

export const SITES: Site[] = [
  { origin: "https://inducksbutbetter-demo.pages.dev", home: "https://inducksbutbetter-demo.pages.dev/", repo: "Jonathan8520/InducksButBetter" },
  { origin: "https://jonathan8520.github.io", home: "https://jonathan8520.github.io/duckdle/", repo: "Jonathan8520/duckdle" },
];

export const TEXT_MAX = 2000;
/** Fin de chaque issue : sert aussi à compter celles du jour. */
export const MARK = "Envoyé depuis le site, sans compte.";

export interface Issue {
  title: string;
  body: string;
  labels: string[];
}

// Caractères invisibles et de contrôle (dont ceux qui renversent le sens d'un texte), sauf la fin de ligne.
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;
const clean = (value: unknown, max: number) =>
  (typeof value === "string" ? value : "").replace(/\r\n?/g, "\n").replace(INVISIBLE, (c) => (c === "\n" ? c : c === "\t" ? " " : "")).trim().slice(0, max).trim();

/** Le texte dans un bloc : ni mise en forme, ni lien, ni « @quelqu'un » qui préviendrait un inconnu. */
export function fenced(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}

/** Une adresse de ce site, ou rien. */
function pageOf(value: unknown, site: Site): string {
  try {
    const url = new URL(clean(value, 600)).href;
    return url.startsWith(site.home) ? url.replace(/[<>()[\]`\s]/g, encodeURIComponent).slice(0, 600) : "";
  } catch {
    return "";
  }
}

/** null : rien à publier (message vide ou illisible). */
export function buildIssue(input: Record<string, unknown>, site: Site): Issue | null {
  const text = clean(input.text, TEXT_MAX);
  if (text.replace(/[^\p{L}\p{N}]/gu, "").length < 3) return null;
  const idea = input.kind === "idea";
  const first = text.split("\n")[0].replace(/\s+/g, " ").trim();
  const title = first.length > 72 ? `${first.slice(0, 71).trimEnd()}…` : first;
  const facts = [
    ["Page", pageOf(input.page, site)],
    ["Juste avant", pageOf(input.from, site)],
    ["Langue", /^[a-z]{2}$/.test(String(input.lang)) ? String(input.lang) : ""],
    ["Appareil", clean(input.device, 60).replace(/[^\p{L}\p{N} ,.]/gu, "")],
  ].flatMap(([name, value]) => (value ? [`- ${name} : ${value}`] : []));
  return {
    title: idea ? `Idée : ${title}` : title,
    body: [fenced(text), facts.join("\n"), MARK].filter(Boolean).join("\n\n"),
    labels: [idea ? "enhancement" : "bug"],
  };
}
