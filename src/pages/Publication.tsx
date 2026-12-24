import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Grid3x3, List } from "lucide-react";
import { Breadcrumbs, Facts, Page, Section } from "../components/page";
import { InducksNote } from "../components/InducksText";
import { InducksRef } from "../components/InducksRef";
import { Cover } from "../components/ui/Media";
import { CountryTag } from "../components/ui/Badges";
import { Input, Segmented } from "../components/ui/Controls";
import { ErrorState, NotFound, Skeleton } from "../components/ui/States";
import { publicationDetail, publicationIssues } from "../data/publications";
import type { IssueTile } from "../data/issues";
import { decodeSegment, inducksUrl, routes } from "../lib/routes";
import { formatDate, formatNumber, shortSize, year, yearSpan } from "../lib/format";
import { countryName, languageName } from "../lib/inducks";
import { recordVisit } from "../lib/visits";

/** Par année, la plus récente d'abord ; les numéros sans date ferment la liste. */
function groupByYear(list: IssueTile[]) {
  const map = new Map<string, IssueTile[]>();
  for (const it of list) {
    const y = year(it.date);
    map.set(y, [...(map.get(y) ?? []), it]);
  }
  return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([y, l]) => [y, l.reverse()] as const);
}

const decadeOf = (it: IssueTile) => year(it.date).slice(0, 3);
/** En dessous, tous les numéros tiennent sur une page. */
const SPLIT = 60;

export default function Publication() {
  const { t } = useTranslation();
  const params = useParams();
  const code = `${decodeSegment(params.country ?? "")}/${decodeSegment(params.pub ?? "")}`;
  const [view, setView] = useState<"grid" | "list">("grid");
  const [filter, setFilter] = useState("");

  const pub = useQuery({ queryKey: ["publication", code], queryFn: () => publicationDetail(code), staleTime: Infinity });
  const issues = useQuery({ queryKey: ["pub-issues", code], queryFn: () => publicationIssues(code), staleTime: Infinity });
  const p = pub.data;

  useEffect(() => {
    if (p) recordVisit({ kind: "publication", code: p.code, label: p.title, href: routes.publication(p.code) });
  }, [p]);

  const [decade, setDecade] = useState<string | null>(null);
  useEffect(() => setDecade(null), [code]);
  const list = issues.data;
  const decades = useMemo(() => [...new Set((list ?? []).map(decadeOf))].sort((a, b) => b.localeCompare(a)), [list]);
  const f = filter.trim().toLowerCase();
  const split = !f && (list?.length ?? 0) > SPLIT && decades.length > 1;
  const shown = decade ?? decades[0];
  const groups = useMemo(() => {
    if (!list) return [];
    if (f) return groupByYear(list.filter((i) => i.number.toLowerCase().includes(f) || (i.title ?? "").toLowerCase().includes(f) || (i.date ?? "").startsWith(f)));
    return groupByYear(split ? list.filter((i) => decadeOf(i) === shown) : list);
  }, [list, f, split, shown]);

  if (pub.isError) return <Page><ErrorState error={pub.error} retry={() => pub.refetch()} /></Page>;
  if (pub.data === null) return <Page title={code}><NotFound what={code} /></Page>;
  if (!p) return <Page><Skeleton w="50%" h={40} /><Skeleton w="100%" h={300} /></Page>;

  return (
    <Page title={p.title} wide>
      <Breadcrumbs
        items={[
          { label: t("nav.publications"), to: routes.magazines() },
          { label: countryName(p.countrycode), to: routes.country(p.countrycode) },
          { label: p.title },
        ]}
      />
      <header className="pub-head">
        <div className="pub-head__cover">
          <Cover img={p.img} alt="" quality="medium" seed={p.code} eager />
        </div>
        <div className="pub-head__text">
          <div className="detail__eyebrow">
            <CountryTag code={p.countrycode} link />
          </div>
          <h1>{p.title}</h1>
          {p.names.length > 0 && <p className="detail__subtitle">{p.names.join(", ")}</p>}
          <Facts
            items={[
              [t("publication.years"), yearSpan(p.first, p.last)],
              [t("publication.issues"), formatNumber(p.issues)],
              [t("publication.language"), languageName(p.lang)],
              [t("publication.size"), shortSize(p.size)],
              [
                t("publication.publishers"),
                p.publishers.map((x) => x.name).join(", "),
              ],
            ]}
          />
        </div>
      </header>

      <Section
        title={t("publication.allIssues", { count: p.issues, n: formatNumber(p.issues) })}
        aside={
          <div className="section__tools">
            <Input
              placeholder={t("publication.filter")}
              aria-label={t("publication.filter")}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="input--sm pub-filter"
            />
            <Segmented
              label={t("common.view")}
              value={view}
              onChange={setView}
              items={[
                { value: "grid", label: <Grid3x3 size={16} />, title: t("common.grid") },
                { value: "list", label: <List size={16} />, title: t("common.list") },
              ]}
            />
          </div>
        }
      >
        {issues.isError && <ErrorState error={issues.error} retry={() => issues.refetch()} />}
        {!issues.data && !issues.isError && <Skeleton w="100%" h={260} />}
        {split && (
          <nav className="year-jump" aria-label={t("publication.jump")}>
            {decades.map((d) => (
              <button key={d} type="button" aria-pressed={d === shown} onClick={() => setDecade(d)}>
                {d ? t("publication.decade", { y: `${d}0` }) : t("publication.noDate")}
              </button>
            ))}
          </nav>
        )}
        {issues.data && !groups.length && <p className="muted">{t("common.nobody", { q: filter.trim() })}</p>}
        {groups.map(([y, list]) => (
          <div key={y} className="year-group">
            <h3 className="year-group__title num">
              {y || t("publication.noDate")} <span className="muted">{formatNumber(list.length)}</span>
            </h3>
            {view === "grid" ? (
              <div className="issue-grid">
                {list.map((it) => (
                  <Link key={it.issuecode} to={routes.issue(it.issuecode, it.publicationcode)} className="issue-tile">
                    <Cover img={it.img} alt="" seed={it.issuecode} />
                    <span className="issue-tile__title num">{it.number}</span>
                    {it.title && <span className="issue-tile__sub">{it.title}</span>}
                    <span className="issue-tile__date">{formatDate(it.date, "short")}</span>
                  </Link>
                ))}
              </div>
            ) : (
              <ul className="issue-lines">
                {list.map((it) => (
                  <li key={it.issuecode}>
                    <Link to={routes.issue(it.issuecode, it.publicationcode)}>
                      <span className="num issue-lines__n">{it.number}</span>
                      <span className="issue-lines__title">{it.title ?? ""}</span>
                      <span className="issue-lines__date num">{formatDate(it.date, "short")}</span>
                      <span className="issue-lines__count num muted">{it.stories ? t("counts.storiesShort", { n: it.stories }) : ""}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </Section>
      <InducksNote text={p.comment} />
      <InducksRef code={p.code} href={inducksUrl.publication(p.code)} share={p.title} />
    </Page>
  );
}
