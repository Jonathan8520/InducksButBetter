import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { QueryResult } from "../db/client";
import { routes } from "../lib/routes";
import { formatNumber } from "../lib/format";

export function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Uint8Array) return `<${v.length} bytes>`;
  return String(v);
}

function linkFor(col: string, v: unknown): string | null {
  if (typeof v !== "string" || !v) return null;
  if (col === "storycode") return routes.story(v);
  if (col === "issuecode") return routes.issue(v);
  if (col === "publicationcode") return routes.publication(v);
  if (col === "personcode") return routes.creator(v);
  if (col === "charactercode") return routes.character(v);
  return null;
}

/**
 * Résultat d'une requête. Les colonnes de codes deviennent des liens vers les fiches ; en mode
 * `friendly` (page Demander), elles disparaissent et c'est le nom lui-même qui porte le lien.
 */
export function ResultTable({ result, friendly = false }: { result: QueryResult; friendly?: boolean }) {
  if (friendly) return <FriendlyTable result={result} />;
  return (
    <div className="table-wrap lab__table">
      <table className="table table--dense">
        <thead>
          <tr>
            {result.columns.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((r, i) => (
            <tr key={i}>
              {result.columns.map((c) => {
                const href = linkFor(c, r[c]);
                const text = cellText(r[c]);
                return (
                  <td key={c} className={typeof r[c] === "number" ? "num" : undefined}>
                    {href ? (
                      <Link className="link" to={href}>
                        {text}
                      </Link>
                    ) : text.length > 160 ? (
                      <span title={text}>{text.slice(0, 160)}…</span>
                    ) : (
                      text
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const CODES = ["storycode", "issuecode", "publicationcode", "personcode", "charactercode"];

/** Titre d'une colonne : dans la langue du site quand on sait de quoi elle parle. */
const GROUPS: Record<string, string> = {
  personcode: "people", charactercode: "characters", publicationcode: "publications", issuecode: "issues", storycode: "stories",
  stories: "stories", issues: "issues", publications: "publications", characters: "characters",
};

/** Les noms de colonnes demandés à l'assistant (functions/_lib/askPrompt.ts). */
const COLUMNS = ["name", "title", "date", "year", "total", "printings", "countries", "pages"];

function FriendlyTable({ result }: { result: QueryResult }) {
  const { t } = useTranslation();
  const shown = result.columns.filter((c) => !CODES.includes(c));
  const columns = shown.length ? shown : result.columns;
  const name = columns.find((c) => result.rows.some((r) => typeof r[c] === "string"));
  const heading = (c: string) => {
    const group = GROUPS[c === name ? (CODES.find((x) => result.columns.includes(x)) ?? c) : c];
    if (group) return t(`palette.groups.${group}`);
    return COLUMNS.includes(c.toLowerCase()) ? t(`ask.columns.${c.toLowerCase()}`) : c.replace(/_/g, " ");
  };
  // Une seule valeur : la réponse, en grand.
  if (result.rows.length === 1 && columns.length === 1) return <p className="ask-figure">{pretty(result.rows[0][columns[0]])}</p>;
  return (
    <div className="table-wrap">
      <table className="table ask-table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} className={c === name ? undefined : "num"}>
                {heading(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((r, i) => {
            const code = CODES.find((c) => linkFor(c, r[c]));
            const href = code ? linkFor(code, r[code]) : null;
            return (
              <tr key={i}>
                {columns.map((c) => (
                  <td key={c} className={c === name ? undefined : "num"}>
                    {c === name && href ? (
                      <Link className="link" to={href}>
                        {pretty(r[c])}
                      </Link>
                    ) : (
                      pretty(r[c], c)
                    )}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Milliers séparés, sauf pour une année. */
const pretty = (v: unknown, column = "") => (typeof v === "number" && !/year|date|ann/i.test(column) ? formatNumber(v) : cellText(v));
