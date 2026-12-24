/**
 * Lecture des réponses du modèle, partagée entre la fonction Cloudflare (qui ne garde en cache
 * qu'une réponse lisible) et le navigateur (qui s'en sert).
 */

/** Premier objet JSON d'une réponse (les modèles l'entourent parfois de texte ou de ```). */
export function extractJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1));
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Chaînes et noms entre guillemets remplacés par des blancs : positions et longueur gardées. */
const blank = (sql: string) => sql.replace(/'(?:[^']|'')*'|"[^"]*"/g, (s) => s[0] + " ".repeat(s.length - 2) + s[0]);

/** La requête d'une réponse, une seule instruction. Un bloc ```sql non refermé est coupé : null. */
export function extractSql(text: string): string | null {
  const block = text.match(/```(?:sql|sqlite)?\s*([\s\S]*?)```/i);
  if (!block && text.includes("```")) return null;
  let sql = (block ? block[1] : text).trim();
  const start = sql.search(/\b(WITH|SELECT)\b/i);
  if (start === -1) return null;
  sql = sql.slice(start).trim();
  const semi = blank(sql).indexOf(";");
  return (semi === -1 ? sql : sql.slice(0, semi)).trim();
}

export function isReadOnly(sql: string): boolean {
  const s = blank(sql).toUpperCase();
  if (!/^\s*(WITH|SELECT)\b/.test(s)) return false;
  // REPLACE(…) est une fonction de texte ; seul REPLACE INTO écrit.
  return !/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|ATTACH|DETACH|PRAGMA|VACUUM|REPLACE\s+INTO)\b/.test(s);
}
