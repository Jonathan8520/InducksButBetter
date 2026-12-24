/**
 * « Où la lire » : la première question qu'on se pose devant une histoire. Les numéros du pays
 * du visiteur, les plus récents d'abord (les plus faciles à trouver), avec leur couverture.
 */
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { issueCovers, storyPublications } from "../data/stories";
import { formatNumber, year } from "../lib/format";
import { useHomeCountry } from "../lib/homeCountry";
import { countryName } from "../lib/inducks";
import { routes } from "../lib/routes";
import { Cover } from "./ui/Media";
import { Select } from "./ui/Controls";
import { Skeleton } from "./ui/States";

export function WhereToRead({ sid, total, kind = "n", compact = false }: { sid: number; total: number; kind?: string | null; compact?: boolean }) {
  const { t } = useTranslation();
  // Regarder ailleurs, sur cette fiche seulement : le pays du visiteur se choisit au bas des pages.
  const mine = useHomeCountry();
  const [home, setCountry] = useState(mine);
  useEffect(() => setCountry(mine), [mine, sid]);
  const max = compact ? 3 : 6;
  const pubs = useQuery({ queryKey: ["story-pubs", sid], queryFn: () => storyPublications(sid), staleTime: Infinity, enabled: total > 0 });
  const here = useMemo(
    () => (pubs.data ?? []).filter((p) => p.countrycode === home).sort((a, b) => (b.date || "0").localeCompare(a.date || "0")),
    [pubs.data, home],
  );
  const recent = here.slice(0, 2 * max);
  const codes = recent.map((p) => p.issuecode);
  const covers = useQuery({ queryKey: ["issue-covers", codes], queryFn: () => issueCovers(codes), staleTime: Infinity, enabled: codes.length > 0 });
  // Un numéro dont on voit la couverture se reconnaît en kiosque ou en brocante : il passe
  // devant les reliures et les recueils sans image.
  const shown = [...recent.filter((p) => !covers.data || covers.data.has(p.issuecode)), ...recent.filter((p) => covers.data && !covers.data.has(p.issuecode))]
    .slice(0, max)
    .sort((a, b) => (b.date || "0").localeCompare(a.date || "0"));
  const options = useMemo(() => {
    // Son pays, et ceux où elle est parue.
    const codes = new Set([mine, ...(pubs.data ?? []).map((p) => p.countrycode)]);
    return [...codes].map((code) => ({ code, name: countryName(code) })).sort((a, b) => a.name.localeCompare(b.name));
  }, [mine, pubs.data]);
  // Jamais parue ici : les pays où elle l'est le plus, pour savoir où chercher.
  const elsewhere = useMemo(() => {
    const n = new Map<string, number>();
    for (const p of pubs.data ?? []) n.set(p.countrycode, (n.get(p.countrycode) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  }, [pubs.data]);

  if (!total) return compact ? null : <p className="muted">{t("where.nowhere")}</p>;
  // Une couverture ou une illustration ne se lit pas.
  const title = kind === "n" || kind === "k" ? "where.title" : "where.printed";
  return (
    <section className={`where${compact ? " where--compact" : ""}`} aria-labelledby={`where-${sid}`}>
      <div className="where__head">
        <h2 id={`where-${sid}`}>{t(title, { country: countryName(home) })}</h2>
        {!compact && options.length > 1 && (
          <Select aria-label={t("home.country")} value={home} onChange={(e) => setCountry(e.target.value)}>
            {options.map((o) => (
              <option key={o.code} value={o.code}>
                {o.name}
              </option>
            ))}
          </Select>
        )}
      </div>
      {!pubs.data ? (
        <Skeleton w="100%" h={compact ? 90 : 170} />
      ) : here.length === 0 ? (
        <p>
          {t("where.never", { country: countryName(home) })}{" "}
          {elsewhere.length > 0 && t("where.elsewhere", { list: elsewhere.map(([c, n]) => `${countryName(c)} (${formatNumber(n)})`).join(", ") })}
        </p>
      ) : (
        <ul className="where__list">
          {shown.map((p) => (
            <li key={p.issuecode}>
              <Link to={routes.issue(p.issuecode, p.publicationcode)}>
                <Cover img={covers.data?.get(p.issuecode)} alt="" seed={p.issuecode} />
                <span className="where__name">
                  {p.publicationTitle} <span className="num">{p.issuecode.slice(p.publicationcode.length).trim()}</span>
                </span>
                <span className="where__date num">{year(p.date) || "—"}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {here.length > max && !compact && (
        <a className="link" href="#publications">
          {t("where.more", { count: here.length, n: formatNumber(here.length) })}
        </a>
      )}
    </section>
  );
}
