/**
 * Aperçus de liens (Open Graph) pour les fiches partagées.
 *
 * Les robots qui fabriquent un aperçu (messageries, réseaux sociaux) ne lancent pas le
 * JavaScript de la page. Pour les adresses de fiches, une fonction Cloudflare renvoie donc le
 * même index.html, mais avec titre, description et image de la fiche, lus dans les petits
 * fichiers produits par scripts/og_index.py. Le visiteur, lui, ne voit aucune différence.
 */

import { photoUrl } from "../../src/lib/photos";

/** Fourni par Cloudflare à l'exécution. */
interface HtmlElement {
  setInnerContent(text: string, options?: { html: boolean }): void;
  append(text: string, options?: { html: boolean }): void;
  setAttribute(name: string, value: string): void;
}
declare const HTMLRewriter: new () => {
  on(selector: string, handlers: { element(e: HtmlElement): void }): InstanceType<typeof HTMLRewriter>;
  transform(response: Response): Response;
};

interface Env {
  ASSETS: { fetch: (input: Request | URL | string) => Promise<Response> };
}

export interface Ctx {
  request: Request;
  env: Env;
  params: Record<string, string | string[]>;
}

export interface Meta {
  title: string;
  description: string;
  image?: string | null;
}

/** Doit rester identique à SHARDS dans scripts/og_index.py. */
const SHARDS: Record<string, number> = { s: 2048, i: 1024, p: 64, a: 64, h: 64 };

/** FNV-1a 32 bits sur l'UTF-8 du code, comme scripts/og_index.py. */
export function shard(key: string, n: number): number {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(key)) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % n;
}

/** La fiche ; null si elle n'existe pas ; undefined si l'index n'a pas pu être lu (on ne sait pas). */
export async function lookup(ctx: Ctx, kind: keyof typeof SHARDS, key: string): Promise<Meta | null | undefined> {
  try {
    const url = new URL(`/og/${kind}/${shard(key, SHARDS[kind])}.json`, ctx.request.url);
    const res = await ctx.env.ASSETS.fetch(url);
    if (!res.ok) return undefined;
    const row = ((await res.json()) as Record<string, string[]>)[key];
    return row ? { title: row[0], description: row[1], image: imageUrl(row[2]) } : null;
  } catch {
    return undefined;
  }
}

/** Segments d'adresse : « W+OS++386-02 » -> « W OS  386-02 » (cf. src/lib/routes.ts). */
export function segments(ctx: Ctx): string[] {
  const raw = ctx.params.path ?? ctx.params.code ?? [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map((s) => {
    try {
      return decodeURIComponent(s.replace(/\+/g, "%20"));
    } catch {
      return s;
    }
  });
}

/** Image intermédiaire d'Inducks, comme mediumUrl dans src/lib/inducks.ts. */
export function imageUrl(img: string | undefined): string | null {
  if (!img) return null;
  const i = img.indexOf("|");
  const site = i === -1 ? "webusers" : img.slice(0, i);
  const path = i === -1 ? img : img.slice(i + 1);
  // Photo d'auteur sur Wikimedia Commons (cf. src/lib/photos.ts).
  if (site === "commons") return photoUrl(path, 250);
  const source = site === "webusers" ? `https://outducks.org/webusers/webusers/${path}` : `https://outducks.org/${site}/${path}`;
  return `https://inducks.org/hr.php?image=${encodeURIComponent(source)}&normalsize=1`;
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Renvoie index.html, enrichi de la fiche quand elle est connue : métadonnées pour les aperçus, et
 * un vrai début de page pour qui ne lance pas le JavaScript (moteurs de recherche). React le
 * remplace en s'ouvrant. Une fiche qui n'existe pas répond 404, avec la même page à l'écran.
 */
export async function page(ctx: Ctx, meta: Meta | null | undefined): Promise<Response> {
  const index = await ctx.env.ASSETS.fetch(new URL("/", ctx.request.url));
  if (!index.ok || meta === undefined) return index;
  if (meta === null) return new Response(index.body, { status: 404, headers: index.headers });
  const url = new URL(ctx.request.url);
  const address = url.origin + url.pathname;
  const set = (value: string) => ({
    element(e: { setAttribute: (k: string, v: string) => void }) {
      e.setAttribute("content", value);
    },
  });
  const rewriter = new HTMLRewriter()
    .on("title", {
      element(e) {
        e.setInnerContent(`${meta.title} | InducksButBetter`);
      },
    })
    .on("head", {
      element(e) {
        e.append(`<link rel="canonical" href="${escape(address)}">`, { html: true });
      },
    })
    .on("#root", {
      element(e) {
        const image = meta.image ? `<p><img src="${escape(meta.image)}" alt="" width="200" referrerpolicy="no-referrer"></p>` : "";
        e.setInnerContent(`<main class="main"><div class="page"><h1>${escape(meta.title)}</h1><p>${escape(meta.description)}</p>${image}</div></main>`, { html: true });
      },
    })
    .on('meta[name="description"]', set(meta.description))
    .on('meta[property="og:title"]', set(meta.title))
    .on('meta[property="og:description"]', set(meta.description))
    .on('meta[property="og:url"]', set(address))
    .on('meta[name="twitter:card"]', set(meta.image ? "summary" : "summary_large_image"));
  if (meta.image) rewriter.on('meta[property="og:image"]', set(meta.image));
  const res = rewriter.transform(index);
  const headers = new Headers(res.headers);
  headers.set("cache-control", "public, max-age=0, must-revalidate");
  return new Response(res.body, { status: 200, headers });
}
