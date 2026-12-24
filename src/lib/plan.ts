/**
 * La fiche de critères écrite par l'assistant (functions/_lib/askPrompt.ts) : lecture prudente,
 * rapprochement des noms avec la question, mots à chercher dans les résumés. Rien ici ne touche
 * la base ni le réseau.
 */
import type { SortKey } from "../data/search";
import { norm } from "./text";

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
  return {
    kind: raw.kind === "issue" || raw.kind === "stats" ? raw.kind : "stories",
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
  const max = Math.max(1, Math.floor(want.length * 0.4));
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

// --- Retrouver une histoire d'après un souvenir ---------------------------------------------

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
export const stem = (w: string) => (w.length > 5 ? w.replace(/(?:ing|ies|ed|es|s)$/, "") : w.length > 3 ? w.replace(/s$/, "") : w);
