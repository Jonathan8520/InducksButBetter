/**
 * Adresses des images d'Inducks (couvertures, premières pages), avec repli sur Duck Database.
 */

// --- Images -------------------------------------------------------------------------------
// La colonne `img` vaut « 2021/12/x.jpg » (site webusers, le plus fréquent) ou
// « site|chemin ». Les images passent par hr.php, le service de redimensionnement
// d'Inducks, qui répond sans contrôle anti-robot et pose le bon référent. Les adresses
// outducks.org ne sont que des clés pour hr.php : ce domaine n'appartient plus à Inducks.
//
// Quand inducks.org ne répond pas, la même image est demandée à Duck Database
// (duckdatabase.org), un autre site de fans qui garde sa propre copie des images d'Inducks.
// Son relais ne sert que l'image d'origine (pas les adresses « thumbnails »), en largeur 320
// ou 640, ou en taille réelle sans largeur.

const OUTDUCKS = "https://outducks.org";
const INDUCKS_HR = "https://inducks.org/hr.php";
const DUCKDB_IMAGE = "https://duckdatabase.org/api/catalog-image";

export type ImageSize = "thumb" | "medium" | "full";

function sourceUrl(img: string): { site: string; path: string } {
  const i = img.indexOf("|");
  if (i === -1) return { site: "webusers", path: img };
  return { site: img.slice(0, i), path: img.slice(i + 1) };
}

function hr(url: string, small: boolean) {
  return `${INDUCKS_HR}?image=${encodeURIComponent(url)}${small ? "&normalsize=1" : ""}`;
}

/** Adresse de l'image d'origine, telle qu'Inducks la nomme. */
function originalUrl(img: string): string {
  const { site, path } = sourceUrl(img);
  if (site === "webusers") return `${OUTDUCKS}/webusers/webusers/${path}`;
  return `${OUTDUCKS}/${site}/${path}`;
}

/** La même image chez Duck Database. */
export function duckDatabaseUrl(img: unknown, size: ImageSize): string | null {
  if (typeof img !== "string" || !img) return null;
  const width = size === "thumb" ? "&width=320" : size === "medium" ? "&width=640" : "";
  return `${DUCKDB_IMAGE}?image=${encodeURIComponent(originalUrl(img))}${width}`;
}

// Inducks en panne : chaque image attendrait son échec avant d'essayer Duck Database. Après
// quelques échecs d'affilée, Duck Database passe donc en premier pendant quelques minutes ;
// une image servie par Inducks remet tout en ordre. L'état survit au rechargement de l'onglet.
const DOWN_AFTER = 3;
const DOWN_FOR_MS = 5 * 60_000;
const DOWN_KEY = "ibb.inducksDownUntil";
let inducksFailures = 0;
let inducksDownUntil = (() => {
  try {
    return Number(sessionStorage.getItem(DOWN_KEY)) || 0;
  } catch {
    return 0;
  }
})();

function setDownUntil(until: number) {
  inducksDownUntil = until;
  try {
    if (until) sessionStorage.setItem(DOWN_KEY, String(until));
    else sessionStorage.removeItem(DOWN_KEY);
  } catch {
    /* stockage indisponible : l'état reste en mémoire */
  }
}

// Les images déjà en route vers Inducks au moment où il est jugé en panne n'attendent pas
// leur propre échec : chaque passage en panne incrémente ce numéro, que les couvertures
// suivent (useSyncExternalStore) pour passer tout de suite à Duck Database.
let downVersion = 0;
const downListeners = new Set<() => void>();

export function subscribeInducksDown(listener: () => void) {
  downListeners.add(listener);
  return () => {
    downListeners.delete(listener);
  };
}

export const inducksDownVersion = () => downVersion;

export const isInducksUrl = (src: string | null | undefined) => !!src && src.startsWith(INDUCKS_HR);

/** Signale qu'une image a fini de charger (ou a échoué), pour suivre l'état d'Inducks. */
export function reportImage(src: string, ok: boolean, now = Date.now()) {
  if (!isInducksUrl(src)) return;
  if (ok) {
    inducksFailures = 0;
    if (inducksDownUntil) setDownUntil(0);
    return;
  }
  inducksFailures += 1;
  if (inducksFailures < DOWN_AFTER) return;
  const wasDown = now < inducksDownUntil;
  setDownUntil(now + DOWN_FOR_MS);
  if (!wasDown) {
    downVersion += 1;
    downListeners.forEach((listener) => listener());
  }
}

/** Adresses à essayer dans l'ordre : Inducks, puis Duck Database (l'inverse si Inducks est en panne). */
export function imageSources(img: unknown, size: ImageSize, now = Date.now()): string[] {
  const inducks = size === "thumb" ? thumbUrl(img) : size === "medium" ? mediumUrl(img) : fullUrl(img);
  const backup = duckDatabaseUrl(img, size);
  if (!inducks || !backup) return [];
  return now < inducksDownUntil ? [backup, inducks] : [inducks, backup];
}

/** Vignette légère (listes, grilles). */
export function thumbUrl(img: unknown): string | null {
  if (typeof img !== "string" || !img) return null;
  const { site, path } = sourceUrl(img);
  if (site.startsWith("thumbnails")) return hr(`${OUTDUCKS}/${site}/${path}`, true);
  return hr(`${OUTDUCKS}/thumbnails/${site}/${path}`, true);
}

/** Image en taille réelle (zoom). */
export function fullUrl(img: unknown): string | null {
  if (typeof img !== "string" || !img) return null;
  const { site, path } = sourceUrl(img);
  if (site === "webusers") return hr(`${OUTDUCKS}/webusers/webusers/${path}`, false);
  return hr(`${OUTDUCKS}/${site}/${path}`, false);
}

/** Image intermédiaire (fiche d'histoire, couverture d'un numéro). */
export function mediumUrl(img: unknown): string | null {
  if (typeof img !== "string" || !img) return null;
  const { site, path } = sourceUrl(img);
  if (site === "webusers") return hr(`${OUTDUCKS}/webusers/webusers/${path}`, true);
  return hr(`${OUTDUCKS}/${site}/${path}`, true);
}
