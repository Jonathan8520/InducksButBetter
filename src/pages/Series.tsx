import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Page, PageHead } from "../components/page";
import { InducksNote } from "../components/InducksText";
import { InducksRef } from "../components/InducksRef";
import { StoriesSection } from "../components/StoriesSection";
import { Button } from "../components/ui/Button";
import { Cover } from "../components/ui/Media";
import { ErrorState, NotFound, Skeleton } from "../components/ui/States";
import { sagas, seriesDetail, seriesKindCounts, seriesStories } from "../data/series";
import { decodeSegment, inducksUrl, routes } from "../lib/routes";
import { formatNumber, yearSpan } from "../lib/format";
import { recordVisit } from "../lib/visits";

const STEP = 36;

/** Les sagas à suivre, parues dans le pays du visiteur. */
export function Sagas() {
  const { t, i18n } = useTranslation();
  const [limit, setLimit] = useState(STEP);
  const list = useQuery({
    queryKey: ["sagas", limit, i18n.resolvedLanguage],
    queryFn: () => sagas(limit),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
  return (
    <Page title={t("nav.sagas")} wide>
      <PageHead title={t("nav.sagas")} lead={t("sagas.lead")} />
      {list.isError && <ErrorState error={list.error} retry={() => list.refetch()} />}
      {!list.data && !list.isError && <Skeleton w="100%" h={400} />}
      <ul className="series-grid">
        {(list.data ?? []).map((s) => (
          <li key={s.code}>
            <Link to={routes.subseries(s.code)}>
              <Cover img={s.img} alt="" seed={s.code} />
              <span className="series-grid__text">
                <strong>{s.name}</strong>
                <small className="num">{t("counts.stories", { count: s.total, n: formatNumber(s.total) })}</small>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {(list.data?.length ?? 0) >= limit && (
        <div className="load-more">
          <Button onClick={() => setLimit(limit + STEP)} disabled={list.isFetching}>
            {t("common.loadMore")}
          </Button>
        </div>
      )}
    </Page>
  );
}

export function Series() {
  const { t, i18n } = useTranslation();
  const code = decodeSegment(useParams().code ?? "");
  const q = useQuery({ queryKey: ["series-detail", code, i18n.resolvedLanguage], queryFn: () => seriesDetail(code), staleTime: Infinity });
  const s = q.data;
  useEffect(() => {
    if (s) recordVisit({ kind: "series", code: s.code, label: s.name, href: routes.subseries(s.code) });
  }, [s]);
  if (q.isError) return <Page><ErrorState error={q.error} retry={() => q.refetch()} /></Page>;
  if (q.data === null) return <Page title={code}><NotFound what={code} /></Page>;
  if (!s) return <Page><Skeleton w="40%" h={40} /><Skeleton w="100%" h={240} /></Page>;
  return (
    <Page title={s.name}>
      <PageHead crumbs={[{ label: t("nav.sagas"), to: routes.sagas() }, { label: s.name }]} title={s.name} lead={yearSpan(s.first, s.last)} />
      <StoriesSection
        key={s.code}
        scope={["series", s.code]}
        // Une saga se lit dans l'ordre.
        order="date_asc"
        load={(opts) => seriesStories(s.code, opts)}
        loadCounts={() => seriesKindCounts(s.code)}
      />
      <InducksNote text={s.comment} />
      <InducksRef code={s.code} href={inducksUrl.subseries(s.code)} share={s.name} />
    </Page>
  );
}
