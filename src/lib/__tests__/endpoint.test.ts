/** La fonction Cloudflare /api/ask, avec un faux modèle et un faux cache. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onRequestPost } from "../../../functions/api/ask";

const PLAN = '{"characters":["Picsou"]}';
let calls: string[] = [];
let reply: (model: string) => unknown;

beforeEach(() => {
  const store = new Map<string, Response>();
  vi.stubGlobal("caches", {
    default: {
      match: async (r: Request) => store.get(r.url)?.clone(),
      put: async (r: Request, v: Response) => void store.set(r.url, v),
    },
  });
  calls = [];
  reply = () => ({ response: PLAN });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const post = (body: unknown, headers: Record<string, string> = {}) =>
  onRequestPost({
    request: new Request("https://site.test/api/ask", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }),
    env: {
      AI: {
        run: async (model) => {
          calls.push(model);
          return reply(model);
        },
      },
    },
  });

describe("/api/ask", () => {
  it("passe au modèle suivant quand la réponse est coupée, et ne la garde pas", async () => {
    reply = () => ({ response: '{"characters":["Pic' });
    expect((await post({ task: "plan", q: "Picsou" })).status).toBe(502);
    expect(calls).toHaveLength(3);
    reply = () => ({ response: PLAN });
    expect((await post({ task: "plan", q: "Picsou" })).status).toBe(200);
    expect(calls).toHaveLength(4);
  });

  it("garde une bonne réponse, sans se laisser tromper par un champ en trop", async () => {
    await post({ task: "plan", q: "Les histoires de Picsou" });
    await post({ task: "plan", q: "  les histoires  de picsou ", hints: "bruit", autre: 1 });
    expect(calls).toHaveLength(1);
  });

  it("corrige deux erreurs différentes par deux réponses différentes", async () => {
    reply = () => ({ response: "```sql\nSELECT 1\n```" });
    await post({ task: "sql", q: "n", previous: "SELECT x", error: "no such column: x" });
    await post({ task: "sql", q: "n", previous: "SELECT x", error: "no rows" });
    expect(calls).toHaveLength(2);
  });

  it("n'attend pas un modèle muet", async () => {
    vi.useFakeTimers();
    let first = true;
    reply = () => {
      if (!first) return { response: PLAN };
      first = false;
      return new Promise(() => {});
    };
    const pending = post({ task: "plan", q: "Picsou" });
    await vi.waitFor(() => expect(calls).toHaveLength(1)); // le calcul de la clé passe d'abord
    await vi.advanceTimersByTimeAsync(12_000);
    expect((await pending).status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it("refuse les autres sites, les corps énormes et les demandes mal formées", async () => {
    const status = async (body: unknown, headers?: Record<string, string>) => (await post(body, headers)).status;
    expect(await status({ task: "plan", q: "z" }, { "sec-fetch-site": "cross-site" })).toBe(403);
    expect(await status({ task: "plan", q: "z", x: "a".repeat(30_000) })).toBe(413);
    expect(await status("pas du json")).toBe(400);
    expect(await status("null")).toBe(400);
    expect(await status({ task: "autre", q: "z" })).toBe(400);
    expect(calls).toHaveLength(0);
    expect(await status({ task: "plan", q: "z" }, { "sec-fetch-site": "same-origin" })).toBe(200);
  });
});
