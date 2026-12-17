/**
 * Photos d'auteurs, hébergées sur Wikimedia Commons (cf. scripts/person_photos.py).
 *
 * La base ne garde que le chemin du fichier sur Commons (« e/e8/Carl_barks.jpg »). Les
 * vignettes se demandent dans une des largeurs standard de Wikimedia (les autres sont
 * refusées) ; le crédit (auteur, licence) est lu sur Commons, seulement sur la fiche.
 */

const UPLOAD = "https://upload.wikimedia.org/wikipedia/commons";
const COMMONS = "https://commons.wikimedia.org";

/** Largeurs de vignettes acceptées par Wikimedia (https://w.wiki/GHai), celles qu'on utilise. */
export type PhotoWidth = 120 | 250;

function parts(path: unknown): { dir: string; name: string } | null {
  if (typeof path !== "string") return null;
  const m = /^([0-9a-f])\/(\1[0-9a-f])\/([^/]+)$/.exec(path);
  return m ? { dir: `${m[1]}/${m[2]}`, name: m[3] } : null;
}

/** Vignette Commons de la largeur demandée. */
export function photoUrl(path: unknown, width: PhotoWidth): string | null {
  const p = parts(path);
  if (!p) return null;
  const name = encodeURIComponent(p.name);
  return `${UPLOAD}/thumb/${p.dir}/${name}/${width}px-${name}`;
}

/** Page du fichier sur Commons (auteur, licence, autres tailles). */
export function photoPage(path: unknown): string | null {
  const p = parts(path);
  return p ? `${COMMONS}/wiki/File:${encodeURIComponent(p.name)}` : null;
}

export interface PhotoCredit {
  artist: string | null;
  license: string | null;
  licenseUrl: string | null;
}

/** Texte brut d'un fragment HTML de Commons (« <a href=…>Nom</a> »), court. */
export function htmlToText(html: unknown, max = 80): string | null {
  if (typeof html !== "string") return null;
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  const text = html
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
      if (e[0] === "#") {
        const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all;
      }
      return entities[e.toLowerCase()] ?? all;
    })
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** Auteur et licence de la photo, lus sur Commons (API publique, sans clé). */
export async function photoCredit(path: unknown, fetcher: typeof fetch = (...args) => fetch(...args)): Promise<PhotoCredit> {
  const p = parts(path);
  if (!p) return { artist: null, license: null, licenseUrl: null };
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    origin: "*",
    prop: "imageinfo",
    iiprop: "extmetadata",
    iiextmetadatafilter: "Artist|LicenseShortName|LicenseUrl",
    titles: `File:${p.name}`,
  });
  const res = await fetcher(`${COMMONS}/w/api.php?${params}`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Commons : HTTP ${res.status}`);
  const data = (await res.json()) as {
    query?: { pages?: { imageinfo?: { extmetadata?: Record<string, { value?: unknown }> }[] }[] };
  };
  const meta = data.query?.pages?.[0]?.imageinfo?.[0]?.extmetadata ?? {};
  const url = meta.LicenseUrl?.value;
  return {
    artist: htmlToText(meta.Artist?.value),
    license: htmlToText(meta.LicenseShortName?.value, 40),
    licenseUrl: typeof url === "string" && /^https?:\/\//.test(url) ? url : null,
  };
}
