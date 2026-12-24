import { Link } from "react-router-dom";
import type { QueryResult } from "../db/client";
import { routes } from "../lib/routes";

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

/** Résultat d'une requête. Les colonnes de codes deviennent des liens vers les fiches. */
export function ResultTable({ result }: { result: QueryResult }) {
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
