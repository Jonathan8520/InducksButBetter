/**
 * Types de contenu proposés dans les listes d'histoires d'un auteur, d'un personnage ou
 * d'une série : histoires, couvertures, illustrations… (codes `kind` d'Inducks regroupés).
 */

export const KIND_GROUPS = {
  stories: ["n", "k"],
  covers: ["c"],
  illustrations: ["i"],
  paintings: ["P", "L"],
  articles: ["a"],
  texts: ["t"],
  games: ["g", "q"],
  spreads: ["f"],
} as const satisfies Record<string, readonly string[]>;

export type KindGroup = keyof typeof KIND_GROUPS;
export type KindFilter = KindGroup | "all";

/** Ordre du menu : les histoires d'abord (le réglage par défaut), « Tout » à la fin. */
export const KIND_FILTERS: KindFilter[] = [...(Object.keys(KIND_GROUPS) as KindGroup[]), "all"];

/** Types qui sont avant tout des images : montrés en galerie plutôt qu'en liste. */
export const VISUAL_KINDS: ReadonlySet<KindFilter> = new Set<KindFilter>(["covers", "illustrations", "paintings", "spreads"]);

export function isKindFilter(value: unknown): value is KindFilter {
  return typeof value === "string" && (KIND_FILTERS as string[]).includes(value);
}

/** Condition SQL sur la colonne `kind` (vide pour « Tout »). Les codes sont des constantes. */
export function kindSql(filter: KindFilter | undefined): string {
  if (filter === "all") return "";
  const codes = KIND_GROUPS[filter ?? "stories"];
  return `kind IN (${codes.map((c) => `'${c}'`).join(", ")})`;
}

export type KindCounts = Record<KindFilter, number>;

/** Regroupe les nombres par code `kind` (requête GROUP BY kind) en nombres par type. */
export function groupKindCounts(rows: { kind: string | null; n: number }[]): KindCounts {
  const counts = Object.fromEntries(KIND_FILTERS.map((k) => [k, 0])) as KindCounts;
  for (const { kind, n } of rows) {
    counts.all += n;
    for (const group of Object.keys(KIND_GROUPS) as KindGroup[]) {
      if ((KIND_GROUPS[group] as readonly string[]).includes(kind ?? "")) counts[group] += n;
    }
  }
  return counts;
}

/**
 * Type à montrer quand le réglage par défaut (« Histoires ») ne donnerait rien : celui qui
 * a le plus d'entrées (un dessinateur de couvertures tombe sur ses couvertures).
 */
export function bestKind(counts: KindCounts): KindFilter {
  let best: KindFilter = "all";
  for (const group of Object.keys(KIND_GROUPS) as KindGroup[]) {
    if (counts[group] > (best === "all" ? 0 : counts[best])) best = group;
  }
  return best;
}
