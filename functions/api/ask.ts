/**
 * functions/api/ask.ts — Assistant côté serveur (Cloudflare Pages Function).
 *
 * POST /api/ask { task, q, … } -> { text, model }   (cf. functions/_lib/askPrompt.ts)
 *
 * Interroge Workers AI via la liaison `AI` (wrangler.toml) : aucune clé n'est exposée au
 * visiteur, et la consigne est écrite ici : l'adresse ne sert qu'à ces trois tâches, pas de
 * modèle gratuit pour tout le monde. Sur le plan gratuit, l'allocation quotidienne est
 * plafonnée sans facturation ; une fois épuisée, l'appel échoue et le client se débrouille
 * sans (src/lib/ai.ts). Une question déjà posée est rendue par le cache, sans rien consommer.
 */
import { buildMessages, MAX_TOKENS, PROMPT_VERSION, type AskRequest, type AskTask } from "../_lib/askPrompt";

interface Env {
  AI?: { run: (model: string, input: unknown) => Promise<unknown> };
}

interface Context {
  request: Request;
  env: Env;
  waitUntil?: (p: Promise<unknown>) => void;
}

/**
 * Modèles essayés dans l'ordre. Cloudflare en retire plusieurs fois par an (erreur 410, code
 * 5028) : il en faut toujours au moins deux, de familles différentes. Dernier contrôle de la
 * liste : décembre 2026, https://developers.cloudflare.com/workers-ai/models/
 */
const GEMMA = "@cf/google/gemma-4-26b-a4b-it";
const GLM = "@cf/zai-org/glm-4.7-flash";
const LLAMA = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const MODELS: Record<AskTask, string[]> = {
  plan: [GEMMA, GLM, LLAMA],
  pick: [GEMMA, GLM, LLAMA],
  sql: [GEMMA, LLAMA],
  // Se souvenir d'un titre demande un modèle plus gros ; la consigne est minuscule, donc peu chère.
  recall: [LLAMA, GEMMA],
};
/** Aussi acceptés dans `model`, pour comparer (scripts/ask_bench.ts). */
const BENCH = [GEMMA, GLM, LLAMA, "@cf/ibm-granite/granite-4.0-h-micro", "@cf/openai/gpt-oss-20b"];
const CACHE_SECONDS = 7 * 24 * 3600;

const json = (body: unknown, status = 200, cache = "no-store") =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": cache },
  });

/** Texte d'une réponse, quelle que soit la forme propre à chaque modèle. */
function textOf(out: unknown): string | null {
  if (typeof out === "string") return out;
  if (!out || typeof out !== "object") return null;
  const o = out as Record<string, unknown>;
  const choices = o.choices as { message?: { content?: unknown } }[] | undefined;
  const content = Array.isArray(choices) ? choices[0]?.message?.content : undefined;
  if (typeof content === "string" && content) return content;
  if (typeof o.response === "string") return o.response;
  // Une réponse JSON arrive parfois déjà lue.
  if (o.response && typeof o.response === "object") return JSON.stringify(o.response);
  if (o.result) return textOf(o.result);
  return null;
}

async function cacheKey(body: AskRequest, model: string): Promise<Request> {
  const q = body.q.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
  const raw = JSON.stringify([PROMPT_VERSION, body.task, q, body.candidates ?? null, body.hints ?? null, body.previous ?? null, model]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return new Request(`https://ask.cache/${hex}`);
}

const edgeCache = (): Cache | null => {
  try {
    return (caches as unknown as { default?: Cache }).default ?? null;
  } catch {
    return null;
  }
};

export async function onRequestPost(context: Context): Promise<Response> {
  const { request, env } = context;
  if (!env.AI) return json({ error: "AI binding unavailable" }, 503);

  let body: AskRequest & { model?: string };
  try {
    body = (await request.json()) as AskRequest & { model?: string };
  } catch {
    return json({ error: "invalid body" }, 400);
  }
  const messages = body && typeof body === "object" && typeof body.q === "string" ? buildMessages(body) : null;
  if (!messages) return json({ error: "invalid request" }, 400);

  const forced = typeof body.model === "string" && BENCH.includes(body.model) ? body.model : null;
  const cache = edgeCache();
  const key = await cacheKey(body, forced ?? "");
  const known = await cache?.match(key).catch(() => undefined);
  if (known) return known;

  const errors: string[] = [];
  for (const model of forced ? [forced] : MODELS[body.task]) {
    try {
      const out = await env.AI.run(model, {
        messages,
        max_tokens: MAX_TOKENS[body.task],
        temperature: 0,
        // Gemma et GLM réfléchissent par défaut : inutile ici, et la réflexion mangerait
        // toute la réponse (max_tokens).
        ...(/gemma|glm/.test(model) ? { chat_template_kwargs: { enable_thinking: false } } : {}),
      });
      const text = textOf(out)
        ?.replace(/<think>[\s\S]*?<\/think>/g, "")
        .trim();
      if (text) {
        const res = json({ text, model }, 200, `public, max-age=${CACHE_SECONDS}`);
        if (cache) {
          const put = cache.put(key, res.clone()).catch(() => {});
          if (context.waitUntil) context.waitUntil(put);
          else await put;
        }
        return res;
      }
      errors.push(`${model}: empty`);
    } catch (err) {
      errors.push(`${model}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return json({ error: errors.join(" | ") }, 502);
}

export function onRequestGet(): Response {
  return json({ ok: true, usage: "POST { task, q }" });
}
