/** « Une erreur, une idée ? » : le message part vers /api/report, qui en fait une issue publique. */
const REPO = "https://github.com/Jonathan8520/InducksButBetter";
export const ISSUES = `${REPO}/issues`;

export type ReportKind = "bug" | "idea";

/** « iPhone, Safari » : de quoi refaire l'essai, sans l'empreinte complète du navigateur. */
export function device(ua = navigator.userAgent): string {
  const system = [["iPhone", /iPhone/], ["iPad", /iPad/], ["Android", /Android/], ["Windows", /Windows/], ["Mac", /Mac OS/], ["Linux", /Linux/]] as const;
  const browser = [["Edge", /Edg/], ["Opera", /OPR\//], ["Samsung Internet", /SamsungBrowser/], ["Firefox", /Firefox|FxiOS/], ["Chrome", /Chrome|CriOS/], ["Safari", /Safari/]] as const;
  return [system, browser].flatMap((list) => list.find(([, re]) => re.test(ua))?.[0] ?? []).join(", ");
}

/** L'adresse de l'issue créée. Lève une erreur si le message n'est pas parti. */
export async function sendReport(kind: ReportKind, text: string, website: string): Promise<string | null> {
  const res = await fetch(`${import.meta.env.BASE_URL.replace(/\/?$/, "/")}api/report`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, text, website, page: window.location.href, lang: document.documentElement.lang.slice(0, 2), device: device() }),
    signal: AbortSignal.timeout(15_000),
  });
  const answer = (await res.json()) as { ok?: boolean; url?: string };
  if (!res.ok || !answer.ok) throw new Error(`report ${res.status}`);
  return answer.url ?? null;
}

/** Le même message, à finir sur GitHub avec un compte : le secours quand l'envoi échoue. */
export const onGithub = (text: string) => `${ISSUES}/new?${new URLSearchParams({ body: `${text}\n\n${window.location.href}` })}`;
