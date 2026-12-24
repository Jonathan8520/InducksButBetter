/**
 * L'assistant : une question en langage courant devient une fiche de critères. Elle part vers
 * /api/ask, la fonction du site adossée à Workers AI (Cloudflare), et nulle part ailleurs. Sans
 * réponse (quota du jour épuisé, réseau coupé), le site se débrouille seul : answerAlone dans
 * data/ask.ts.
 */
import type { AskRequest, AskTask } from "../../functions/_lib/askPrompt";

export { extractJson } from "../../functions/_lib/answer";

/**
 * Patience par tâche (ms). Les titres devinés et la relecture ne font qu'améliorer la réponse :
 * on les attend moins longtemps.
 */
const PATIENCE_MS: Record<AskTask, number> = { plan: 24_000, recall: 11_000, pick: 11_000 };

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

/** Le texte de la réponse. Lève une erreur si l'assistant ne répond pas. */
export function ask(req: AskRequest, signal?: AbortSignal): Promise<string> {
  return within(PATIENCE_MS[req.task], signal, async (inner) => {
    const base = import.meta.env.BASE_URL.replace(/\/?$/, "/");
    const res = await fetch((import.meta.env.VITE_ASK_URL as string | undefined) ?? `${base}api/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
      signal: inner,
    });
    if (!res.ok) throw new Error(`assistant ${res.status}`);
    const json = (await res.json()) as { text?: string };
    if (!json?.text) throw new Error("empty answer");
    return json.text;
  });
}
