/** Aperçus de liens et réponses des fiches (functions/), avec un faux réécrivain de HTML. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { shard, type Ctx } from "../../../functions/_lib/og";
import { onRequestGet as issue } from "../../../functions/issues/[[path]]";
import { onRequestGet as story } from "../../../functions/stories/[[path]]";

/** Garde ce que la fonction écrit, dans l'ordre. */
class Rewriter {
  handlers: { element: (e: unknown) => void }[] = [];
  on(_selector: string, h: { element: (e: unknown) => void }) {
    this.handlers.push(h);
    return this;
  }
  transform() {
    const out: string[] = [];
    const e = { setInnerContent: (t: string) => out.push(t), append: (t: string) => out.push(t), setAttribute: (_: string, v: string) => out.push(v) };
    this.handlers.forEach((h) => h.element(e));
    return new Response(out.join("\n"));
  }
}
beforeAll(() => void vi.stubGlobal("HTMLRewriter", Rewriter));
afterAll(() => void vi.unstubAllGlobals());

const files: Record<string, Record<string, string[]>> = {};
const put = (kind: string, n: number, key: string, row: string[]) => ((files[`/og/${kind}/${shard(key, n)}.json`] ??= {})[key] = row);
put("p", 64, "fr/PM", ["Picsou Magazine", "France, 1972-2026, 603 numéros", ""]);
put("i", 1024, "fr/PM 300", ["Picsou Magazine 300", "janvier 1997, 3 histoires", "2016/01/x.jpg"]);
put("s", 2048, "W OS  223-02", ["Perdus <dans> les Andes", "Carl Barks", ""]);

const ask = (get: (c: Ctx) => Promise<Response>, path: string, readable = true) =>
  get({
    request: new Request(`https://site.test/x/${path}`),
    params: { path: path.split("/") },
    env: {
      ASSETS: {
        fetch: async (u) => {
          const { pathname } = new URL(String(u));
          if (pathname === "/") return new Response("accueil");
          return readable ? new Response(JSON.stringify(files[pathname] ?? {})) : new Response("", { status: 500 });
        },
      },
    },
  });

describe("fonctions Cloudflare", () => {
  it("ne lisent rien hors de functions/ : la publication ne reçoit que ce dossier et le site compilé", () => {
    const files = import.meta.glob<string>("../../../functions/**/*.ts", { query: "?raw", import: "default", eager: true });
    expect(Object.keys(files).length).toBeGreaterThan(5);
    const outside = Object.entries(files).filter(([, text]) => /from "[^"]*(?:src|scripts)\//.test(text));
    expect(outside.map(([name]) => name)).toEqual([]);
  });
});

describe("fiches partagées", () => {
  it("un numéro : sa couverture et sa date, ou à défaut le nom de son magazine", async () => {
    const found = await (await ask(issue, "fr/PM/300")).text();
    expect(found).toContain("janvier 1997, 3 histoires");
    expect(found).toContain("2016%2F01%2Fx.jpg");
    expect(await (await ask(issue, "fr/PM/9999")).text()).toContain("Picsou Magazine 9999");
  });
  it("un titre est échappé dans la page", async () => {
    expect(await (await ask(story, "W+OS++223-02")).text()).toContain("<h1>Perdus &#60;dans&#62; les Andes</h1>");
  });
  it("404 pour une fiche qui n'existe pas, mais jamais quand l'index est illisible", async () => {
    expect((await ask(story, "RIEN")).status).toBe(404);
    expect((await ask(issue, "fr/RIEN/1")).status).toBe(404);
    expect((await ask(story, "RIEN", false)).status).toBe(200);
  });
});
