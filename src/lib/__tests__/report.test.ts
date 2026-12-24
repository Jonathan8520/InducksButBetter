/** La fonction Cloudflare /api/report, avec un faux GitHub. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onRequestOptions, onRequestPost } from "../../../functions/api/report";
import { buildIssue, MARK, SITES } from "../../../functions/_lib/report";

const [IBB, DUCKDLE] = SITES;
let sent: { url: string; method: string; auth: string | null; body: { title: string; body: string; labels: string[] } | null }[] = [];
let latest: { created_at: string; body: string }[] = [];
let status = 201;

beforeEach(() => {
  sent = [];
  latest = [];
  status = 201;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    sent.push({ url, method, auth: new Headers(init.headers).get("authorization"), body: init.body ? JSON.parse(String(init.body)) : null });
    if (method === "GET") return Response.json(latest, { status: status === 401 ? 401 : 200 });
    return Response.json({ html_url: "https://github.com/x/y/issues/7" }, { status });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const post = (body: unknown, origin: string | null = IBB.origin, token: string | undefined = "jeton") =>
  onRequestPost({
    request: new Request("https://site.test/api/report", { method: "POST", headers: origin ? { origin } : {}, body: typeof body === "string" ? body : JSON.stringify(body) }),
    env: { GITHUB_TOKEN: token },
  });

describe("/api/report", () => {
  it("écrit l'issue dans le dépôt du site d'où vient le message, et rend son adresse", async () => {
    const res = await post({ kind: "bug", text: "La recherche ne trouve rien", page: `${IBB.home}ask?q=picsou`, lang: "fr", device: "iPhone, Safari" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, url: "https://github.com/x/y/issues/7" });
    expect(sent.map((x) => x.method)).toEqual(["GET", "POST"]);
    expect(sent[1].url).toBe("https://api.github.com/repos/Jonathan8520/InducksButBetter/issues");
    expect(sent[1].auth).toBe("Bearer jeton");
    expect(sent[1].body).toMatchObject({ title: "La recherche ne trouve rien", labels: ["bug"] });
    expect(sent[1].body?.body).toContain("- Page : https://inducksbutbetter-demo.pages.dev/ask?q=picsou");

    await post({ kind: "idea", text: "Un mode à deux" }, DUCKDLE.origin);
    expect(sent[3].url).toBe("https://api.github.com/repos/Jonathan8520/duckdle/issues");
    expect(sent[3].body).toMatchObject({ title: "Idée : Un mode à deux", labels: ["enhancement"] });
  });
  it("laisse Duckdle appeler depuis son domaine, et personne d'autre", async () => {
    const ask = (origin: string) => onRequestOptions({ request: new Request("https://site.test/api/report", { method: "OPTIONS", headers: { origin } }), env: {} });
    expect(ask(DUCKDLE.origin).headers.get("access-control-allow-origin")).toBe(DUCKDLE.origin);
    expect(ask("https://ailleurs.test").headers.get("access-control-allow-origin")).toBeNull();
    expect((await post({ text: "Bonjour" }, "https://ailleurs.test")).status).toBe(403);
    expect((await post({ text: "Bonjour" }, null)).status).toBe(403);
    expect(sent).toHaveLength(0);
  });
  it("refuse le vide, le trop long et l'illisible, et laisse un robot croire qu'il a réussi", async () => {
    expect((await post({ text: "  ... " })).status).toBe(400);
    expect((await post("{")).status).toBe(400);
    expect((await post("null")).status).toBe(400);
    expect((await post({ text: "a".repeat(20_000) })).status).toBe(413);
    const bot = await post({ text: "Achetez mes montres", website: "https://spam.test" });
    expect(await bot.json()).toEqual({ ok: true });
    expect(sent).toHaveLength(0);
  });
  it("s'arrête à trente messages par jour, sans compter les issues écrites à la main ni celles d'hier", async () => {
    const now = new Date().toISOString();
    latest = Array.from({ length: 30 }, () => ({ created_at: now, body: `x ${MARK}` }));
    expect((await post({ text: "Un de trop" })).status).toBe(429);
    latest[0] = { created_at: now, body: "écrite sur GitHub" };
    latest[1] = { created_at: "2026-01-01T00:00:00Z", body: MARK };
    expect((await post({ text: "Celui-ci passe" })).status).toBe(200);
  });
  it("dit que ça n'a pas marché sans jeton, ou quand GitHub refuse, sans donner le détail", async () => {
    expect((await post({ text: "Bonjour" }, IBB.origin, "")).status).toBe(503);
    status = 401;
    const res = await post({ text: "Bonjour" });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "github" });
  });
});

describe("issue écrite", () => {
  it("enferme le texte : ni mention, ni lien, ni bloc refermé", () => {
    const issue = buildIssue({ text: "Salut @torvalds\n```\n<script>alert(1)</script> #12\n````" }, IBB)!;
    expect(issue.body.startsWith("`````text\n")).toBe(true);
    expect(issue.body.indexOf("`````", 5)).toBeGreaterThan(issue.body.indexOf("````\n"));
  });
  it("n'écrit ni adresse étrangère, ni balise dans les informations, ni caractère invisible", () => {
    const issue = buildIssue({ text: "Titre\u202Erenversé\u0000", page: "https://mechant.test/", from: `${DUCKDLE.home}#/intrus`, lang: "<b>", device: "[x](http://y) @moi" }, DUCKDLE)!;
    expect(issue.title).toBe("Titrerenversé");
    expect(issue.body).not.toMatch(/mechant|<b>|@moi|\]\(/);
    expect(issue.body).toContain("- Juste avant : https://jonathan8520.github.io/duckdle/#/intrus");
  });
  it("coupe un long titre et garde le texte entier", () => {
    const text = "mot ".repeat(60).trim();
    const issue = buildIssue({ text }, IBB)!;
    expect(issue.title.length).toBeLessThanOrEqual(72);
    expect(issue.body).toContain(text);
  });
});
