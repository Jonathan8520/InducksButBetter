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
