/** Minuscules sans accents : la même transformation que `norm()` dans scripts/build_db.py. */
export function norm(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLocaleLowerCase("en")
    .replace(/ß/g, "ss")
    // « œufs » se tape « oeufs » : le clavier français n'a pas de œ.
    .replace(/œ/g, "oe")
    .replace(/æ/g, "ae");
}

/** Clé d'un nom : sans accents ni ponctuation (« Prof. Pardal », « Tic & Tac »). Voir `namekey()` dans scripts/build_db.py. */
export const nameKey = (name: string) =>
  norm(name)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Code d'histoire compacté : minuscules, sans espaces (colonne story_code.code). */
export const packCode = (code: string) => code.toLowerCase().replace(/\s+/g, "");

/** Petits mots de liaison. « Sans », « sauf » ou « ou » changent le sens : ils n'y sont pas. */
export const SMALL = /^(?:l|la|le|les|un|une|des|du|de|d|et|en|au|aux|par|sont|the|a|an|and|of|by|in|der|die|das|den|dem|und|von|vom|mit|im|il|lo|gli|i|e|di|da|del|della|dei|con|nel|nella|el|los|las|y|por|o|os|as|do|dos|em|no|na|com|het|een|van|met|door|ist|sind|were|was|is|are)$/;

/**
 * Transforme une saisie libre en requête FTS5 sûre : chaque mot entre guillemets (aucun
 * opérateur ne passe), le dernier en préfixe pour suggérer pendant la frappe.
 */
export function ftsWords(input: string, prefixLast = true, everyWord = false): string | null {
  const words = norm(input)
    .replace(/["*^:()]/g, " ")
    .split(/[\s\-–—_,.;!?'’/\\]+/u)
    .filter((w) => w.length > 0);
  if (!words.length) return null;
  // Les mots de liaison ne départagent rien et coûtent cher : « le » est dans un titre français sur cinq.
  // `everyWord` les garde : un titre complet se retrouve mieux avec eux.
  const telling = everyWord ? words : words.filter((w) => !SMALL.test(w));
  return (telling.length ? telling : words)
    .map((w, i, all) => (prefixLast && i === all.length - 1 ? `"${w}"*` : `"${w}"`))
    .join(" ");
}

/** Requête pour une table FTS trigramme : sous-chaîne, au moins 3 caractères. */
export function ftsTrigram(input: string): string | null {
  const q = norm(input).replace(/"/g, " ").replace(/\s+/g, " ").trim();
  if (q.length < 3) return null;
  return `"${q}"`;
}

/** Initiales pour les avatars monogrammes. */
export function initials(name: string): string {
  const parts = name
    .replace(/\(.*?\)|\[.*?\]/g, "")
    .split(/[\s-]+/)
    .filter((p) => /\p{L}/u.test(p));
  if (!parts.length) return name.slice(0, 2).toUpperCase();
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Teinte stable dérivée d'un code (avatars, couvertures absentes). */
export function hue(code: string): number {
  let h = 0;
  for (let i = 0; i < code.length; i++) h = (h * 31 + code.charCodeAt(i)) >>> 0;
  return h % 360;
}
