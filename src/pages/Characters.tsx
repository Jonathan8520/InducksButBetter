import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Facts, Page, PageHead } from "../components/page";
import { InducksNote } from "../components/InducksText";
import { InducksRef } from "../components/InducksRef";
import { StoriesSection } from "../components/StoriesSection";
import { YearChart } from "../components/YearChart";
import { Avatar } from "../components/ui/Media";
import { Button } from "../components/ui/Button";
import { Disclosure, Input } from "../components/ui/Controls";
import { ErrorState, NotFound, Skeleton, Spinner } from "../components/ui/States";
import { characterDetail, characterKindCounts, characterStories, searchCharacters, topCharacters, universeDetail, worlds } from "../data/characters";
import { storyCards } from "../data/stories";
import { decodeSegment, inducksUrl, routes } from "../lib/routes";
import { formatDate, formatNumber } from "../lib/format";
import { languageName } from "../lib/inducks";
import { recordVisit } from "../lib/visits";

interface Listed {
  code: string;
  name: string;
  stories: number;
}

function PeopleList({ list, ranked = false }: { list: Listed[]; ranked?: boolean }) {
  const { t } = useTranslation();
  return (
    <ul className="people-list">
      {list.map((c, i) => (
        <li key={c.code}>
          <Link to={routes.character(c.code)}>
            {ranked && <span className="people-list__rank num">{i + 1}</span>}
            <Avatar name={c.name} code={c.code} size={40} />
            <span className="people-list__main">
              <strong>{c.name}</strong>
            </span>
            <span className="people-list__n num">{t("counts.stories", { count: c.stories, n: formatNumber(c.stories) })}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function Characters() {
  const { t, i18n } = useTranslation();
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const h = setTimeout(() => setDebounced(q.trim()), 180);
    return () => clearTimeout(h);
  }, [q]);
  const top = useInfiniteQuery({
    queryKey: ["characters", i18n.resolvedLanguage],
    queryFn: ({ pageParam }) => topCharacters(60, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last, all) => (last.length === 60 ? all.length * 60 : undefined),
    staleTime: Infinity,
  });
  const known = useQuery({ queryKey: ["worlds", i18n.resolvedLanguage], queryFn: worlds, staleTime: Infinity });
  const searching = debounced.length >= 3;
  const found = useQuery({
    queryKey: ["char-search", debounced, i18n.resolvedLanguage],
    queryFn: () => searchCharacters(debounced),
    enabled: searching,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
  return (
    <Page title={t("characters.title")}>
      <PageHead title={t("characters.title")} lead={t("characters.lead")}>
        <Input className="input--lg" placeholder={t("characters.searchHint")} aria-label={t("characters.search")} value={q} onChange={(e) => setQ(e.target.value)} />
        {known.data && !searching && (
          <ul className="chips chips--links">
            {known.data.map((w) => (
              <li key={w.code}>
                <Link to={routes.universe(w.code)}>{w.name}</Link>
              </li>
            ))}
          </ul>
        )}
      </PageHead>
      {top.isError && <ErrorState error={top.error} retry={() => top.refetch()} />}
      {!top.data && !top.isError && <Skeleton w="100%" h={400} />}
      {searching && found.data?.length === 0 && <p className="muted">{t("common.nobody", { q: debounced })}</p>}
      <PeopleList list={searching ? (found.data ?? []) : (top.data?.pages.flat() ?? [])} ranked={!searching} />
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

export function Character() {
  const { t, i18n } = useTranslation();
  const code = decodeSegment(useParams().code ?? "");
  const q = useQuery({ queryKey: ["character", code, i18n.resolvedLanguage], queryFn: () => characterDetail(code), staleTime: Infinity });
  const first = useQuery({
    queryKey: ["cards", [q.data?.first_sid]],
    queryFn: () => storyCards([q.data!.first_sid!]),
    enabled: !!q.data?.first_sid,
    staleTime: Infinity,
  });
  const c = q.data;

  useEffect(() => {
    if (c) recordVisit({ kind: "character", code: c.code, label: c.localName, href: routes.character(c.code) });
  }, [c]);

  const names = useMemo(() => {
    const by = new Map<string, string[]>();
    for (const n of c?.names ?? []) {
      const arr = by.get(n.name) ?? [];
      arr.push(n.lang);
      by.set(n.name, arr);
    }
    return [...by.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [c]);

  if (q.isError) return <Page><ErrorState error={q.error} retry={() => q.refetch()} /></Page>;
  if (q.data === null) return <Page title={code}><NotFound what={code} /></Page>;
  if (!c) return <Page><Skeleton w="40%" h={40} /><Skeleton w="100%" h={240} /></Page>;
  const firstStory = first.data?.[0];
  const lists = [
    { title: t("character.topArtists"), to: routes.creator, items: c.creators },
    { title: t("character.coCharacters"), to: routes.character, items: c.coCharacters },
  ].filter((x) => x.items.length > 0);

  return (
    <Page title={c.localName}>
      <PageHead
        crumbs={[{ label: t("nav.characters"), to: routes.characters() }, { label: c.localName }]}
        title={
          <span className="person-title">
            <Avatar name={c.localName} code={c.code} size={56} />
            <span>{c.localName}</span>
          </span>
        }
        lead={c.localName !== c.name ? c.name : undefined}
      />
      <Facts
        items={[
          [
            t("character.firstAppearance"),
            firstStory ? (
              <Link className="link" to={routes.story(firstStory.storycode)}>
                {firstStory.title ? `${firstStory.title} (${formatDate(firstStory.date)})` : formatDate(firstStory.date)}
              </Link>
            ) : (
              ""
            ),
          ],
          [
            t("character.universes"),
            c.universes.length ? (
              <span className="inline-list">
                {c.universes.map((u) => (
                  <Link key={u.code} className="link" to={routes.universe(u.code)}>
                    {u.name}
                  </Link>
                ))}
              </span>
            ) : (
              ""
            ),
          ],
          [t("character.aliases"), c.aliases.join(", ")],
        ]}
      />

      <StoriesSection
        key={c.code}
        scope={["character", c.code]}
        load={(opts) => characterStories(c.code, opts)}
        loadCounts={() => characterKindCounts(c.code)}
      />

      {lists.length > 0 && (
        <div className="two-col">
          {lists.map((l) => (
            <section className="section" key={l.title}>
              <h2>{l.title}</h2>
              <ol className="rank-list">
                {l.items.slice(0, 8).map((p) => (
                  <li key={p.code}>
                    <Link className="link" to={l.to(p.code)}>
                      {p.name}
                    </Link>
                    <span className="num muted">{formatNumber(p.total)}</span>
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </div>
      )}

      <YearChart years={c.years} label={t("chart.title")} hrefFor={(y) => routes.search({ char: c.code, from: String(y), to: String(y) })} />

      {names.length > 1 && (
        <Disclosure title={t("character.names", { count: names.length })}>
          <dl className="lang-list lang-list--compact">
            {names.map(([name, langs]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd className="muted">{langs.map((l) => languageName(l)).join(", ")}</dd>
              </div>
            ))}
          </dl>
        </Disclosure>
      )}
      <InducksNote text={c.comment} />
      <InducksRef code={c.code} href={inducksUrl.character(c.code)} share={c.localName} />
    </Page>
  );
}

const MEMBERS = 60;

export function Universe() {
  const { t, i18n } = useTranslation();
  const code = decodeSegment(useParams().code ?? "");
  const [limit, setLimit] = useState(MEMBERS);
  useEffect(() => setLimit(MEMBERS), [code]);
  const q = useQuery({
    queryKey: ["universe", code, limit, i18n.resolvedLanguage],
    queryFn: () => universeDetail(code, limit),
    placeholderData: (prev) => (prev?.code === code ? prev : undefined),
    staleTime: Infinity,
  });
  const u = q.data;
  if (q.isError) return <Page><ErrorState error={q.error} retry={() => q.refetch()} /></Page>;
  if (q.data === null) return <Page title={code}><NotFound what={code} /></Page>;
  if (!u) return <Page><Skeleton w="40%" h={40} /><Skeleton w="100%" h={240} /></Page>;
  return (
    <Page title={u.name}>
      <PageHead crumbs={[{ label: t("nav.characters"), to: routes.characters() }, { label: u.name }]} title={u.name} />
      <PeopleList list={u.members} />
      {u.members.length >= limit && (
        <div className="load-more">
          <Button onClick={() => setLimit(limit + 4 * MEMBERS)} disabled={q.isFetching}>
            {q.isFetching ? <Spinner size={14} /> : t("common.loadMore")}
          </Button>
        </div>
      )}
    </Page>
  );
}
