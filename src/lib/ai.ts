/**
 * Assistant en ligne : une question en langage courant devient des critères de recherche.
 *
 * Aucun modèle n'est téléchargé dans le navigateur. Par défaut, la question part vers
 * /api/ask (fonction Cloudflare adossée à Workers AI, sans clé côté visiteur), puis vers un
 * service public sans clé si celui-ci ne répond pas. Un visiteur peut aussi brancher sa
 * propre clé (Groq, OpenRouter, Mistral, Gemini) : elle reste dans son navigateur et n'est
 * envoyée qu'au fournisseur choisi.
 */
import { buildMessages, MAX_TOKENS, type AskRequest, type AskTask, type ChatMessage } from "../../functions/_lib/askPrompt";
import { extractJson, extractSql, isReadOnly, repairSql } from "../../functions/_lib/answer";
import { settings, type AiProvider } from "./store";

export { extractJson, extractSql, isReadOnly, repairSql };

interface ProviderDef {
  url: string;
  model: string;
  headers: (key: string) => Record<string, string>;
}

const PROVIDERS: Record<Exclude<AiProvider, "auto" | "off">, ProviderDef> = {
  groq: {
    url: "https://api.groq.com/openai/v1/chat/completions",
    model: "llama-3.3-70b-versatile",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
  },
  openrouter: {
    url: "https://openrouter.ai/api/v1/chat/completions",
    model: "openrouter/free",
    headers: (k) => ({ Authorization: `Bearer ${k}`, "X-Title": "InducksButBetter" }),
  },
  mistral: {
    url: "https://api.mistral.ai/v1/chat/completions",
    model: "mistral-small-latest",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
  },
  gemini: {
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    model: "gemini-flash-latest",
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
  },
};

async function openAiCall(
  url: string,
  headers: Record<string, string>,
  model: string,
  messages: ChatMessage[],
  maxTokens: number,
  signal?: AbortSignal,
) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ model, messages, temperature: 0, max_tokens: maxTokens }),
    signal,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`${res.status} ${body.slice(0, 160)}`);
  }
  const json = await res.json();
  const text: string | undefined = json?.choices?.[0]?.message?.content ?? json?.response ?? json?.result?.response;
  if (!text) throw new Error("empty answer");
  return text;
}

/** Fonction Cloudflare du site (Workers AI). */
async function viaSite(req: AskRequest, signal?: AbortSignal) {
  const base = import.meta.env.BASE_URL.replace(/\/?$/, "/");
  const res = await fetch((import.meta.env.VITE_ASK_URL as string | undefined) ?? `${base}api/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
    signal,
  });
  if (!res.ok) throw new Error(`site ${res.status}`);
  const json = await res.json();
  if (!json?.text) throw new Error(json?.error ?? "empty answer");
  return json.text as string;
}

export interface AskResult {
  text: string;
  provider: string;
}

/** Vrai si le visiteur a coupé l'assistant dans les réglages. */
export const aiOff = () => settings.get().aiProvider === "off";

/**
 * Patience par service (ms). Les titres devinés et la relecture ne font qu'améliorer la réponse :
 * on les attend moins longtemps.
 */
const PATIENCE_MS: Record<AskTask, number> = { plan: 24_000, recall: 11_000, pick: 11_000, sql: 40_000 };

/** Un appel qui s'arrête quand le visiteur s'en va, ou quand le service reste muet. */
async function within<T>(ms: number, signal: AbortSignal | undefined, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const control = new AbortController();
  const stop = () => control.abort(signal?.reason);
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(() => control.abort(new DOMException("no answer in time", "TimeoutError")), ms);
  try {
    return await call(control.signal);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/** Lance une tâche de l'assistant. Lève une erreur si aucun service ne répond. */
export async function ask(req: AskRequest, signal?: AbortSignal): Promise<AskResult> {
  const messages = buildMessages(req);
  if (!messages) throw new Error("empty question");
  // Les services extérieurs comptent parfois la réflexion dans la réponse : on laisse de la marge.
  const room = MAX_TOKENS[req.task] + 900;
  const { aiProvider, aiKey, aiModel } = settings.get();
  if (aiProvider === "off") throw new Error("off");
  if (aiProvider !== "auto" && aiKey) {
    const p = PROVIDERS[aiProvider];
    const text = await within(2 * PATIENCE_MS[req.task], signal, (s) => openAiCall(p.url, p.headers(aiKey), aiModel || p.model, messages, room, s));
    return { text, provider: aiProvider };
  }
  const errors: string[] = [];
  for (const [name, fn] of [
    ["workers-ai", (s: AbortSignal) => viaSite(req, s)],
    // Service public sans clé, en dernier recours (100 réponses par jour et par réseau).
    ["pollinations", (s: AbortSignal) => openAiCall("https://text.pollinations.ai/openai", {}, "openai", messages, room, s)],
  ] as const) {
    try {
      return { text: await within(PATIENCE_MS[req.task], signal, fn), provider: name };
    } catch (err) {
      if (signal?.aborted) throw err;
      errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(errors.join(" | "));
}

export const PROVIDER_IDS = Object.keys(PROVIDERS) as (keyof typeof PROVIDERS)[];
export const defaultModel = (p: AiProvider) => (p in PROVIDERS ? PROVIDERS[p as keyof typeof PROVIDERS].model : "");
