import { useEffect, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Facts, Page, PageHead } from "../components/page";
import { YearChart } from "../components/YearChart";
import { InducksNote } from "../components/InducksText";
import { InducksRef } from "../components/InducksRef";
import { StoriesSection } from "../components/StoriesSection";
import { CreatorAvatar, PhotoCredit, usePersonPhoto } from "../components/people";
import { CountryTag } from "../components/ui/Badges";
import { Button } from "../components/ui/Button";
import { Input, Select } from "../components/ui/Controls";
import { ErrorState, NotFound, Skeleton, Spinner } from "../components/ui/States";
import { nationalities, personDetail, personKindCounts, personStories, searchPeople, topPeople } from "../data/people";
import { decodeSegment, inducksUrl, routes } from "../lib/routes";
import { formatDate, formatNumber } from "../lib/format";
import { countryName } from "../lib/inducks";
import { recordVisit } from "../lib/visits";

export function Creators() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const nat = params.get("nat") ?? "";
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const h = setTimeout(() => setDebounced(q.trim()), 180);
    return () => clearTimeout(h);
  }, [q]);

  const nats = useQuery({ queryKey: ["nationalities"], queryFn: nationalities, staleTime: Infinity });
  const top = useInfiniteQuery({
    queryKey: ["people", nat],
    queryFn: ({ pageParam }) => topPeople(nat || undefined, 60, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last, all) => (last.length === 60 ? all.length * 60 : undefined),
    staleTime: Infinity,
  });
  const searching = debounced.length >= 3;
  const found = useQuery({
    queryKey: ["people-search", debounced, nat],
    queryFn: () => searchPeople(debounced, nat || undefined),
    enabled: searching,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
  const list = searching ? (found.data ?? []) : (top.data?.pages.flat() ?? []);
  const natOptions = useMemo(
    () => (nats.data ?? []).map((n) => ({ ...n, label: countryName(n.code) })).sort((a, b) => a.label.localeCompare(b.label)),
    [nats.data],
  );

  return (
    <Page title={t("creators.title")}>
      <PageHead title={t("creators.title")} lead={t("creators.lead")}>
        <div className="toolbar">
          <Input className="input--lg" placeholder={t("creators.search")} aria-label={t("creators.search")} value={q} onChange={(e) => setQ(e.target.value)} />
          <Select
            aria-label={t("creators.nationality")}
            value={nat}
            onChange={(e) => {
              const next = new URLSearchParams(params);
              if (e.target.value) next.set("nat", e.target.value);
              else next.delete("nat");
              setParams(next, { replace: true });
            }}
          >
            <option value="">{t("creators.allNationalities")}</option>
            {natOptions.map((n) => (
              <option key={n.code} value={n.code}>
                {n.label}
              </option>
            ))}
          </Select>
        </div>
      </PageHead>
      {top.isError && <ErrorState error={top.error} retry={() => top.refetch()} />}
      {!top.data && !top.isError && <Skeleton w="100%" h={400} />}
      {searching && found.data?.length === 0 && <p className="muted">{t("common.nobody", { q: debounced })}</p>}
      <ul className="people-list">
        {list.map((p, i) => (
          <li key={p.code}>
            <Link to={routes.creator(p.code)}>
              {!searching && <span className="people-list__rank num">{i + 1}</span>}
              <CreatorAvatar name={p.name} code={p.code} size={40} />
              <span className="people-list__main">
                <strong>{p.name}</strong>
                {p.nationality && (
                  <small>
                    <CountryTag code={p.nationality} />
                  </small>
                )}
              </span>
              <span className="people-list__n num">{t("story.printings", { count: p.prints, n: formatNumber(p.prints) })}</span>
            </Link>
          </li>
        ))}
      </ul>
      {!searching && top.hasNextPage && (
        <div className="load-more">
          <Button onClick={() => top.fetchNextPage()} disabled={top.isFetchingNextPage}>
            {top.isFetchingNextPage ? <Spinner size={14} /> : t("common.loadMore")}
          </Button>
        </div>
      )}
    </Page>
  );
}

export function Creator() {
  const { t } = useTranslation();
  const code = decodeSegment(useParams().code ?? "");
  const q = useQuery({ queryKey: ["person", code], queryFn: () => personDetail(code), staleTime: Infinity });
  const p = q.data;
  const [params, setParams] = useSearchParams();
  const role = ["write", "draw"].find((r) => r === params.get("role")) ?? "";
  const setRole = (value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set("role", value);
    else next.delete("role");
    next.delete("page");
    setParams(next, { replace: true });
  };
  const photo = usePersonPhoto(code);

  useEffect(() => {
    if (p) recordVisit({ kind: "creator", code: p.code, label: p.name, href: routes.creator(p.code) });
  }, [p]);

  if (q.isError) return <Page><ErrorState error={q.error} retry={() => q.refetch()} /></Page>;
  if (q.data === null) return <Page title={code}><NotFound what={code} /></Page>;
  if (!p) return <Page><Skeleton w="40%" h={40} /><Skeleton w="100%" h={240} /></Page>;

  // Le filtre n'a de sens que pour qui a fait les deux.
  const did = (roles: string) => p.roleCounts.some((r) => roles.includes(r.role) && r.n > 0);
  const lists = [
    { title: t("creator.topCharacters"), to: routes.character, items: p.topCharacters },
    { title: t("creator.collaborators"), to: routes.creator, items: p.collaborators },
  ].filter((x) => x.items.length > 0);

  return (
    <Page title={p.name}>
      <PageHead
        crumbs={[{ label: t("nav.creators"), to: routes.creators() }, { label: p.name }]}
        title={
          <span className="person-title">
            <CreatorAvatar name={p.name} code={p.code} size={photo ? 88 : 56} />
            <span>{p.name}</span>
          </span>
        }
      />
      <Facts
        items={[
          [t("creator.nationality"), p.nationality ? <Link className="link" to={`${routes.creators()}?nat=${p.nationality}`}>{countryName(p.nationality)}</Link> : ""],
          [t("creator.born"), [formatDate(p.born), p.bornplace].filter(Boolean).join(", ")],
          [t("creator.died"), [formatDate(p.died), p.diedplace].filter(Boolean).join(", ")],
          [t("creator.birthname"), p.birthname],
          [t("creator.aliases"), p.aliases.join(", ")],
          [t("creator.photo"), photo ? <PhotoCredit path={photo} key="ph" /> : null],
        ]}
      />

      {!p.entries ? (
        <p className="muted">{t("creator.none")}</p>
      ) : (
        <StoriesSection
          key={p.code}
          scope={["person", p.code, role]}
          load={(opts) => personStories(p.code, { ...opts, role })}
          loadCounts={() => personKindCounts(p.code, role)}
          tools={
            did("pw") && did("ai") ? (
              <Select aria-label={t("search.role")} value={role} onChange={(e) => setRole(e.target.value)}>
                <option value="">{t("creator.allRoles")}</option>
                <option value="write">{t("search.roleWrite")}</option>
                <option value="draw">{t("search.roleDraw")}</option>
              </Select>
            ) : undefined
          }
        />
      )}

      {lists.length > 0 && (
        <div className="two-col">
          {lists.map((l) => (
            <section className="section" key={l.title}>
              <h2>{l.title}</h2>
              <ol className="rank-list">
                {l.items.slice(0, 8).map((x) => (
                  <li key={x.code}>
                    <Link className="link" to={l.to(x.code)}>
                      {x.name}
                    </Link>
                    <span className="num muted">{formatNumber(x.total)}</span>
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </div>
      )}

      <YearChart years={p.years} label={t("chart.title")} hrefFor={(y) => routes.search({ by: p.code, from: String(y), to: String(y) })} />

      <InducksNote text={p.comment} />
      {p.links.length > 0 && (
        <ul className="link-list">
          {p.links.map((l) => (
            <li key={l.url}>
              <a className="link" href={l.url} target="_blank" rel="noreferrer">
                {l.site}
              </a>
            </li>
          ))}
        </ul>
      )}
      <InducksRef code={p.code} href={inducksUrl.creator(p.code)} share={p.name} />
    </Page>
  );
}
