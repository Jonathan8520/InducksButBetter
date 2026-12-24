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
//
// Enfin, notre propre copie (mirror/ : une VM qui recopie les vignettes d'Inducks en WebP de
// 240 px) ne dépend de personne. Une fois remplie, elle sert en premier pour les vignettes ;
// sinon elle n'est qu'un dernier recours. Éteinte ou injoignable, elle ne ralentit rien.

const OUTDUCKS = "https://outducks.org";
const INDUCKS_HR = "https://inducks.org/hr.php";
const DUCKDB_IMAGE = "https://duckdatabase.org/api/catalog-image";
export const MIRROR = "https://ibb.141-253-117-231.sslip.io";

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

/** La même image dans notre copie : /i/<site>/<chemin>.webp (cf. mirror/mirror.py). */
export function mirrorUrl(img: unknown): string | null {
  if (typeof img !== "string" || !img) return null;
  const { site, path } = sourceUrl(img);
  const parts = [site, ...path.split("/")];
  if (parts.some((p) => !p || p === "." || p === "..")) return null;
  return `${MIRROR}/i/${parts.map(encodeURIComponent).join("/")}.webp`;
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
const MIRROR_RECHECK_AFTER = 8;
const DOWN_FOR_MS = 5 * 60_000;
const DOWN_KEY = "ibb.inducksDownUntil";
let inducksFailures = 0;
let inducksAnswered = false;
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
const isMirrorUrl = (src: string | null | undefined) => !!src && src.startsWith(`${MIRROR}/`);

function notifyDown() {
  downVersion += 1;
  downListeners.forEach((listener) => listener());
}

// Notre copie : son état (status.json) n'est lu qu'à la première image qu'Inducks ne sert pas, ou
// s'il reste muet. Tant qu'elle n'a pas répondu, ou pas fini de se remplir (« complete »), elle
// n'est qu'un dernier recours. Après plusieurs échecs d'affilée, on relit simplement son état.
type MirrorState = "unknown" | "up" | "down";
let mirrorState: MirrorState = "unknown";
let mirrorComplete = false;
let mirrorFailures = 0;
let probing: Promise<MirrorState> | null = null;

export const mirrorStatus = () => mirrorState;

/** Vérifie que la copie répond et si elle est complète (une fois à la fois ; 4 s au plus). */
export function probeMirror(fetcher: typeof fetch = (...args) => fetch(...args)): Promise<MirrorState> {
  if (probing) return probing;
  probing = (async () => {
    let next: MirrorState = "down";
    let complete = false;
    try {
      const res = await fetcher(`${MIRROR}/status.json`, { cache: "no-store", signal: AbortSignal.timeout(4000) });
      // 404 : la copie répond mais n'a encore rien écrit.
      if (res.ok || res.status === 404) next = "up";
      if (res.ok) complete = ((await res.json()) as { complete?: unknown })?.complete === true;
    } catch {
      /* injoignable, ou réponse illisible : la copie reste de côté */
    }
    const was = mirrorState;
    mirrorState = next;
    mirrorComplete = next === "up" && complete;
    // Les images qui attendaient la copie passent tout de suite à la source suivante.
    if (next === "down" && was !== "down") notifyDown();
    probing = null;
    return next;
  })();
  return probing;
}

/** Une connexion qui pend n'échoue pas : sans une seule image après quelques secondes, on interroge notre copie. */
export function probeIfSilent() {
  if (!inducksAnswered && mirrorState === "unknown") void probeMirror();
}

/** Signale qu'une image a fini de charger (ou a échoué), pour suivre l'état des sources. */
export function reportImage(src: string, ok: boolean, now = Date.now()) {
  if (isMirrorUrl(src)) {
    mirrorFailures = ok ? 0 : mirrorFailures + 1;
    if (mirrorFailures >= MIRROR_RECHECK_AFTER) {
      mirrorFailures = 0;
      void probeMirror();
    }
    return;
  }
  if (!isInducksUrl(src)) return;
  if (ok) {
    inducksAnswered = true;
    inducksFailures = 0;
    if (inducksDownUntil) setDownUntil(0);
    return;
  }
  inducksFailures += 1;
  // Tant qu'Inducks répond, personne n'interroge notre copie.
  if (mirrorState === "unknown") void probeMirror();
  if (inducksFailures < DOWN_AFTER) return;
  const wasDown = now < inducksDownUntil;
  setDownUntil(now + DOWN_FOR_MS);
  if (!wasDown) notifyDown();
}

type Source = "mirror" | "inducks" | "duckdb";

/** Vrai si l'adresse vient d'une source jugée en panne (une image qui l'attend peut passer). */
export function isSourceDown(src: string | null | undefined, now = Date.now()): boolean {
  if (isInducksUrl(src)) return now < inducksDownUntil;
  if (isMirrorUrl(src)) return mirrorState === "down";
  return false;
}

/**
 * Adresses à essayer dans l'ordre : Inducks, Duck Database, puis notre copie (plus petite) ;
 * pour les vignettes, notre copie d'abord une fois complète. Une source en panne (ou pas
 * encore vérifiée, pour la copie) passe à la fin.
 */
export function imageSources(img: unknown, size: ImageSize, now = Date.now()): string[] {
  const inducks = size === "thumb" ? thumbUrl(img) : size === "medium" ? mediumUrl(img) : fullUrl(img);
  const duckdb = duckDatabaseUrl(img, size);
  if (!inducks || !duckdb) return [];
  const urls: Record<Source, string | null> = { inducks, duckdb, mirror: mirrorUrl(img) };
  const order: Source[] =
    size === "thumb" && mirrorComplete ? ["mirror", "inducks", "duckdb"] : ["inducks", "duckdb", "mirror"];
  const healthy = (s: Source) => (s === "inducks" ? now >= inducksDownUntil : s === "mirror" ? mirrorState === "up" : true);
  return [...order.filter(healthy), ...order.filter((s) => !healthy(s))]
    .map((s) => urls[s])
    .filter((u): u is string => !!u);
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
