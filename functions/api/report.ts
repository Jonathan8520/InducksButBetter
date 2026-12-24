/**
 * functions/api/report.ts — « Une erreur, une idée ? », sans compte (Cloudflare Pages Function).
 *
 * POST /api/report { kind, text, page, lang, device } -> { ok, url }
 *
 * Écrit une issue publique sur le dépôt du site d'où vient le message : InducksButBetter ou Duckdle.
 * Créer une issue demande un jeton GitHub, que le navigateur ne doit jamais voir : il vit ici, dans
 * le secret GITHUB_TOKEN, avec le seul droit d'écrire des issues sur ces deux dépôts. Sans lui (absent,
 * expiré), le formulaire propose d'écrire directement sur GitHub.
 *
 * Contre les abus : un champ piège, une taille bornée, et un nombre de messages par jour. Rien n'est
 * gardé sur le visiteur, pas même une empreinte de son adresse IP.
 */
import { buildIssue, MARK, SITES } from "../_lib/report";

interface Context {
  request: Request;
  env: { GITHUB_TOKEN?: string };
}

const MAX_BODY = 12_000;
/** Par site. Au-delà, c'est un robot : le reste attendra demain. */
const PER_DAY = 30;

const siteOf = (request: Request) => SITES.find((s) => s.origin === request.headers.get("origin"));

/** Duckdle est sur un autre domaine : le navigateur demande d'abord la permission. */
const cors = (request: Request): Record<string, string> => {
  const site = siteOf(request);
  return { vary: "Origin", ...(site ? { "access-control-allow-origin": site.origin } : {}) };
};

export function onRequestOptions({ request }: Context): Response {
  return new Response(null, {
    status: 204,
    headers: { ...cors(request), "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" },
  });
}

export async function onRequestPost({ request, env }: Context): Promise<Response> {
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...cors(request) } });

  const site = siteOf(request);
  if (!site) return reply(403, { error: "unknown site" });
  let input: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY) return reply(413, { error: "too long" });
    input = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return reply(400, { error: "invalid body" });
  }
  if (!input || typeof input !== "object") return reply(400, { error: "invalid body" });
  // Le champ caché n'est rempli que par un robot : il croit avoir réussi.
  if (input.website) return reply(200, { ok: true });
  const issue = buildIssue(input, site);
  if (!issue) return reply(400, { error: "empty" });
  if (!env.GITHUB_TOKEN) return reply(503, { error: "not configured" });

  const github = (path: string, init?: RequestInit) =>
    fetch(`https://api.github.com/repos/${site.repo}/issues${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${env.GITHUB_TOKEN}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "inducksbutbetter-report",
        "content-type": "application/json",
      },
    });
  try {
    const latest = await github(`?state=all&sort=created&direction=desc&per_page=${PER_DAY}`);
    if (!latest.ok) throw new Error(`list ${latest.status}`);
    const since = Date.now() - 86_400_000;
    const today = ((await latest.json()) as { created_at: string; body: string | null }[]).filter((x) => Date.parse(x.created_at) > since && x.body?.includes(MARK));
    if (today.length >= PER_DAY) return reply(429, { error: "too many today" });

    const created = await github("", { method: "POST", body: JSON.stringify(issue) });
    if (!created.ok) throw new Error(`create ${created.status}`);
    return reply(200, { ok: true, url: ((await created.json()) as { html_url: string }).html_url });
  } catch (err) {
    // Le détail reste dans le journal de Cloudflare : il ne regarde pas le visiteur.
    console.error("report:", err instanceof Error ? err.message : err);
    return reply(502, { error: "github" });
  }
}
