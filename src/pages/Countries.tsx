/** Les magazines d'un pays : on arrive sur le sien, et l'on change de pays d'un geste. */
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Page, PageHead, Section } from "../components/page";
import { CountrySelect } from "../components/Preferences";
import { IssueShelf } from "../components/IssueShelf";
import { Cover } from "../components/ui/Media";
import { CountryTag } from "../components/ui/Badges";
import { Input } from "../components/ui/Controls";
import { ErrorState, NotFound, Skeleton } from "../components/ui/States";
import { countries, country, countryPublications, type PublicationRow } from "../data/publications";
import { latestIssues } from "../data/issues";
import { decodeSegment, routes } from "../lib/routes";
import { formatNumber, yearSpan } from "../lib/format";
import { countryName } from "../lib/inducks";
import { norm } from "../lib/text";
import { recordVisit } from "../lib/visits";

export function Countries() {
  const { t } = useTranslation();
  const [filter, setFilter] = useState("");
  const q = useQuery({ queryKey: ["countries"], queryFn: countries, staleTime: Infinity });
  const list = useMemo(() => {
    const nf = norm(filter);
    return (q.data ?? [])
      .map((c) => ({ ...c, label: countryName(c.code, c.name) }))
      .filter((c) => !nf || norm(c.label).includes(nf) || c.code === nf);
  }, [q.data, filter]);
  return (
    <Page title={t("countries.title")}>
      <PageHead title={t("countries.title")}>
        <Input className="input--lg" placeholder={t("countries.filter")} aria-label={t("countries.filter")} value={filter} onChange={(e) => setFilter(e.target.value)} />
      </PageHead>
      {q.isError && <ErrorState error={q.error} retry={() => q.refetch()} />}
      {!q.data && !q.isError && <Skeleton w="100%" h={400} />}
      <ul className="country-list">
        {list.map((c) => (
          <li key={c.code}>
            <Link to={routes.country(c.code)}>
              <CountryTag code={c.code} decorative />
              <span className="country-list__name">{c.label}</span>
              <span className="country-list__n num">{t("counts.publications", { count: c.publications, n: formatNumber(c.publications) })}</span>
              <span className="country-list__n num muted">{t("counts.issues", { count: c.issues, n: formatNumber(c.issues) })}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Page>
  );
}

function Magazines({ title, list, max = 24 }: { title: string; list: PublicationRow[]; max?: number }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  if (!list.length) return null;
  const shown = all ? list : list.slice(0, max);
  return (
    <Section title={title}>
      <ul className="pub-table">
        {shown.map((p) => (
          <li key={p.code}>
            <Link to={routes.publication(p.code)}>
              <span className="pub-table__cover">
                <Cover img={p.img} alt="" seed={p.code} />
              </span>
              <span className="pub-table__main">
                <strong>{p.title}</strong>
              </span>
              <span className="pub-table__years num">{yearSpan(p.first, p.last)}</span>
              <span className="pub-table__n num">{t("counts.issues", { count: p.issues, n: formatNumber(p.issues) })}</span>
            </Link>
          </li>
        ))}
      </ul>
      {list.length > shown.length && (
        <button className="more-btn" onClick={() => setAll(true)}>
          {t("common.showAll", { n: formatNumber(list.length) })}
        </button>
      )}
    </Section>
  );
}

/** Un magazine sans numéro depuis dix-huit mois ne paraît sans doute plus. */
function recently(): string {
  const d = new Date();
  d.setMonth(d.getMonth() - 18);
  return d.toISOString().slice(0, 10);
}

export function Country() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const code = decodeSegment(useParams().code ?? "");
  const [filter, setFilter] = useState("");
  useEffect(() => setFilter(""), [code]);
  const info = useQuery({ queryKey: ["country", code], queryFn: () => country(code), staleTime: Infinity });
  const pubs = useQuery({ queryKey: ["country-pubs", code], queryFn: () => countryPublications(code), staleTime: Infinity });
  const latest = useQuery({ queryKey: ["latest", code, 12], queryFn: () => latestIssues(code, 12), staleTime: Infinity });
  const name = countryName(code, info.data?.name);

  useEffect(() => {
    if (info.data) recordVisit({ kind: "country", code, label: name, href: routes.country(code) });
  }, [info.data, code, name]);

  const nf = norm(filter.trim());
  const groups = useMemo(() => {
    const list = pubs.data ?? [];
    if (nf) return { found: list.filter((p) => norm(p.title).includes(nf)), current: [], past: [], small: [] };
    const since = recently();
    const [small, real] = [list.filter((p) => p.issues <= 3), list.filter((p) => p.issues > 3)];
    return { found: [], current: real.filter((p) => (p.last ?? "") >= since), past: real.filter((p) => (p.last ?? "") < since), small };
  }, [pubs.data, nf]);

  if (info.data === null) return <Page title={code}><NotFound what={code} /></Page>;

  return (
    <Page title={`${t("nav.publications")}, ${name}`} wide>
      <PageHead title={t("nav.publications")}>
        <div className="toolbar">
          <CountrySelect value={code} onChange={(c) => navigate(routes.country(c))} label={t("home.country")} />
          <Input placeholder={t("country.filter")} aria-label={t("country.filter")} value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
      </PageHead>
      {pubs.isError && <ErrorState error={pubs.error} retry={() => pubs.refetch()} />}
      {!nf && latest.data && latest.data.length > 0 && (
        <Section title={t("country.latest")}>
          <IssueShelf list={latest.data} />
        </Section>
      )}
      {!pubs.data && !pubs.isError && <Skeleton w="100%" h={300} />}
      {nf && pubs.data && !groups.found.length && <p className="muted">{t("common.nobody", { q: filter.trim() })}</p>}
      <Magazines key={`found ${code}`} title={t("country.found", { count: groups.found.length, n: formatNumber(groups.found.length) })} list={groups.found} max={60} />
      <Magazines key={`current ${code}`} title={t("country.current")} list={groups.current} max={60} />
      <Magazines key={`past ${code}`} title={t("country.past")} list={groups.past} />
      <Magazines key={`small ${code}`} title={t("country.small")} list={groups.small} max={8} />
    </Page>
  );
}
