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
import { extractJson, extractSql } from "../_lib/answer";
import { buildMessages, MAX_TOKENS, type AskRequest, type AskTask, type ChatMessage } from "../_lib/askPrompt";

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
/** Une vraie demande tient en quelques Ko (la plus longue : 14 résumés à relire). */
const MAX_BODY = 20_000;
/** Au-delà, un modèle muet est abandonné (ms). */
const PATIENCE_MS: Record<AskTask, number> = { plan: 11_000, recall: 9_000, pick: 9_000, sql: 18_000 };
/** Le même modèle répond en une seconde, ou en dix. Passé ce délai, le suivant part aussi. */
const LATE_MS: Record<AskTask, number> = { plan: 2_500, recall: 3_000, pick: 2_500, sql: 6_000 };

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

/** Une réponse coupée ou illisible ne se rend pas, et surtout ne se garde pas une semaine. */
const usable = (task: AskTask, text: string) => (task === "sql" ? !!extractSql(text) : !!extractJson(text));

function inTime<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  work.catch(() => {}); // un échec arrivé trop tard n'intéresse plus personne
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * La première réponse lisible. Le modèle suivant part quand le précédent échoue ou tarde ; le
 * premier peut encore gagner.
 */
function firstUsable(task: AskTask, models: string[], run: (model: string) => Promise<unknown>): Promise<{ text: string; model: string }> {
  return new Promise((resolve, reject) => {
    const errors: string[] = [];
    let next = 0;
    let running = 0;
    let done = false;
    let late: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      clearTimeout(late);
      if (done || next >= models.length) return;
      const model = models[next++];
      running++;
      late = setTimeout(start, LATE_MS[task]);
      inTime(PATIENCE_MS[task], run(model))
        .then((out) => {
          const text = textOf(out)
            ?.replace(/<think>[\s\S]*?<\/think>/g, "")
            .trim();
          if (!text || !usable(task, text)) throw new Error(text ? "unreadable" : "empty");
          if (done) return;
          done = true;
          clearTimeout(late);
          resolve({ text, model });
        })
        .catch((err: unknown) => {
          errors.push(`${model}: ${err instanceof Error ? err.message : String(err)}`);
          running--;
          if (done) return;
          if (next < models.length) start();
          else if (!running) {
            clearTimeout(late);
            reject(new Error(errors.join(" | ")));
          }
        });
    };
    start();
  });
}

/**
 * La clé est faite de ce que le modèle lit, et de rien d'autre : une consigne changée change la
 * clé, un champ en trop dans la demande ne la change pas.
 */
async function cacheKey(messages: ChatMessage[], maxTokens: number, model: string): Promise<Request> {
  const raw = JSON.stringify([messages, maxTokens, model]).normalize("NFC").replace(/\s+/g, " ").toLowerCase();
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

  // Le quota du jour est partagé par tous les visiteurs : il ne sert qu'aux pages de ce site.
  if (request.headers.get("sec-fetch-site") === "cross-site") return json({ error: "cross-site request" }, 403);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return json({ error: "body too large" }, 413);

  let body: AskRequest & { model?: string };
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY) return json({ error: "body too large" }, 413);
    body = JSON.parse(raw) as AskRequest & { model?: string };
  } catch {
    return json({ error: "invalid body" }, 400);
  }
  const messages = body && typeof body === "object" && typeof body.q === "string" ? buildMessages(body) : null;
  if (!messages) return json({ error: "invalid request" }, 400);

  const forced = typeof body.model === "string" && BENCH.includes(body.model) ? body.model : null;
  const cache = edgeCache();
  const key = await cacheKey(messages, MAX_TOKENS[body.task], forced ?? "");
  const known = await cache?.match(key).catch(() => undefined);
  if (known) return known;

  const ai = env.AI;
  try {
    const answer = await firstUsable(body.task, forced ? [forced] : MODELS[body.task], async (model) =>
      ai.run(model, {
        messages,
        max_tokens: MAX_TOKENS[body.task],
        temperature: 0,
        // Gemma et GLM réfléchissent par défaut : inutile ici, et la réflexion mangerait
        // toute la réponse (max_tokens).
        ...(/gemma|glm/.test(model) ? { chat_template_kwargs: { enable_thinking: false } } : {}),
      }),
    );
    const res = json(answer, 200, `public, max-age=${CACHE_SECONDS}`);
    if (cache) {
      const put = cache.put(key, res.clone()).catch(() => {});
      if (context.waitUntil) context.waitUntil(put);
      else await put;
    }
    return res;
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export function onRequestGet(): Response {
  return json({ ok: true, usage: "POST { task, q }" });
}
