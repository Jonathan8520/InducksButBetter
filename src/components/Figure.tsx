/**
 * La réponse à une question chiffrée : un nombre en grand, un classement en barres, ou une
 * courbe par année. Une seule série, donc une seule couleur ; chaque ligne porte son chiffre et
 * mène à la fiche.
 */
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { Figure as Data } from "../data/figures";
import { formatNumber } from "../lib/format";
import { YearChart } from "./YearChart";

export function Figure({ figure, hrefForYear }: { figure: Data; hrefForYear?: (year: number) => string }) {
  const { t } = useTranslation();
  const { rows, by, what } = figure;
  if (!by) {
    const [{ n, to }] = rows;
    const text = t(`counts.${what}`, { count: n, n: formatNumber(n) });
    return <p className="figure__number">{to ? <Link to={to}>{text}</Link> : text}</p>;
  }
  const title = t("figure.title", { by: t(`figure.by.${by}`), what: t(`figure.what.${what}`) });
  if (by === "year") return <YearChart years={rows.map((r) => `${r.label}:${r.n}`).join(",")} hrefFor={hrefForYear} label={title} />;
  const max = Math.max(...rows.map((r) => r.n));
  return (
    <figure className="figure">
      <figcaption>{title}</figcaption>
      <ol>
        {rows.map((r) => (
          <li key={r.to ?? r.label}>
            <Link to={r.to ?? "#"}>
              <span className="figure__label">{r.label}</span>
              <span className="figure__n num">{formatNumber(r.n)}</span>
              <span className="figure__bar" aria-hidden>
                <span style={{ width: `${(100 * r.n) / max}%` }} />
              </span>
            </Link>
          </li>
        ))}
      </ol>
    </figure>
  );
}
