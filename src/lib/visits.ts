/** Dernières fiches consultées, gardées dans ce navigateur : proposées quand la barre est vide. */
export interface Visit {
  kind: "story" | "issue" | "creator" | "character" | "publication" | "series" | "universe" | "country";
  code: string;
  label: string;
  sub?: string;
  href: string;
}

const KEY = "ibb.visits";
export function recordVisit(v: Visit) {
  try {
    const list: Visit[] = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    const next = [v, ...list.filter((x) => x.href !== v.href)].slice(0, 12);
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* stockage indisponible */
  }
}
export function recentVisits(): Visit[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
}
