import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, Maximize2 } from "lucide-react";
import { Breadcrumbs, Facts, Page, Section } from "../components/page";
import { InducksNote } from "../components/InducksText";
import { ButtonLink } from "../components/ui/Button";
import { InducksRef } from "../components/InducksRef";
import { Cover, FullImage } from "../components/ui/Media";
import { CountryTag } from "../components/ui/Badges";
import { Dialog } from "../components/ui/Overlay";
import { ErrorState, NotFound, Skeleton } from "../components/ui/States";
import { issueDetail, type TocEntry } from "../data/issues";
import { decodeSegment, inducksUrl, routes } from "../lib/routes";
import { formatDate, formatNumber, formatPrice, shortSize } from "../lib/format";
import { countryName, kindLabel, rolesLabel } from "../lib/inducks";
import { recordVisit } from "../lib/visits";

/** Ce qui change la lecture : le reste (codes imprimés, notes entre indexeurs) est sur Inducks. */
const NOTE_KEYS = ["changes", "cut", "minor", "missing", "mirrored", "sideways", "uncertain", "hero"] as const;

function TocNotes({ notes }: { notes: TocEntry["notes"] }) {
  const { t } = useTranslation();
  const items = NOTE_KEYS.filter((k) => notes?.[k]);
  if (!notes || !items.length) return null;
  return (
    <ul className="toc-notes">
      {items.map((k) => (
        <li key={k}>
          {notes[k] === 1 ? (
            t(`toc.notes.${k}`)
          ) : (
            <>
              <span className="muted">{t(`toc.notes.${k}`)}</span> {String(notes[k])}
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

function Toc({ toc }: { toc: TocEntry[] }) {
  const { t } = useTranslation();
  // Dans un numéro entièrement inédit, la pastille sur chaque ligne n'apprend rien :
  // on ne la montre que lorsqu'elle distingue des rééditions.
  const content = toc.filter((e) => e.kind === "n" || e.kind === "k");
  // « Illustration de Don Rosa », faute de titre.
  const nameOf = (e: TocEntry) => {
    const kind = kindLabel(e.kind) || t("story.untitled");
    return e.title || (e.people[0] && e.kind !== "c" ? t("toc.by", { kind, name: e.people[0].name }) : kind);
  };
  const markFirsts = content.some((e) => !e.first);
  return (
    <ol className="toc">
      {toc.map((e) => (
        <li key={e.pos + e.entry} className={`toc__row${e.kind === "c" ? " toc__row--cover" : ""}`}>
          <div className="toc__thumb">
            {e.storycode ? (
              <Link to={routes.story(e.storycode)} tabIndex={-1} aria-hidden>
                <Cover img={e.img} alt="" seed={e.storycode} />
              </Link>
            ) : (
              <Cover img={e.img} alt="" seed={e.entry} />
            )}
          </div>
          <div className="toc__main">
            <h3 className="toc__title">
              {e.storycode ? (
                <Link to={routes.story(e.storycode)}>{nameOf(e)}</Link>
              ) : (
                nameOf(e)
              )}
            </h3>
            {e.originalTitle && <p className="toc__original">{e.originalTitle}</p>}
            <p className="toc__meta">
              {e.kind && e.title && <span>{kindLabel(e.kind)}</span>}
              {e.pages && <span>{t("story.pagesShort", { n: e.pages })}</span>}
              {e.part && <span>{t("story.part", { n: e.part })}</span>}
              {markFirsts && e.first > 0 && (
                <span className="first-tag">{t(e.first === 1 ? "toc.worldFirst" : "toc.first")}</span>
              )}
            </p>
            {e.people.length > 0 && (
              <p className="toc__people">
                {e.people.map((p, i) => (
                  <span key={p.code}>
                    {i > 0 && ", "}
                    <Link className="person-link" to={routes.creator(p.code)}>
                      {p.name}
                    </Link>
                    <span className="muted"> ({rolesLabel(p.roles).toLowerCase()})</span>
                  </span>
                ))}
              </p>
            )}
            <TocNotes notes={e.notes} />
          </div>
        </li>
      ))}
    </ol>
  );
}

export default function Issue() {
  const { t, i18n } = useTranslation();
  const params = useParams();
  const pub = `${decodeSegment(params.country ?? "")}/${decodeSegment(params.pub ?? "")}`;
  const number = decodeSegment(params.number ?? "");
  const [zoom, setZoom] = useState(false);
  const q = useQuery({
    queryKey: ["issue", pub, number, i18n.resolvedLanguage],
    queryFn: () => issueDetail(pub, number),
    staleTime: Infinity,
  });
  const d = q.data;
  const navigate = useNavigate();
  const firsts = d ? new Set(d.toc.filter((e) => e.first && e.sid).map((e) => e.sid)).size : 0;

  // Flèches gauche et droite : numéro précédent ou suivant, comme on feuillette une pile.
  useEffect(() => {
    if (!d) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, select, [contenteditable], [role=dialog], svg")) return;
      const to = e.key === "ArrowLeft" ? d.prev : e.key === "ArrowRight" ? d.next : null;
      if (to) navigate(routes.issue(to.issuecode, d.publicationcode));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [d, navigate]);

  useEffect(() => {
    if (d)
      recordVisit({
        kind: "issue",
        code: d.issuecode,
        label: `${d.publicationTitle} ${d.number}`,
        href: routes.issue(d.issuecode, d.publicationcode),
      });
  }, [d]);

  if (q.isError) return <Page><ErrorState error={q.error} retry={() => q.refetch()} /></Page>;
  if (q.data === null) return <Page title={`${pub} ${number}`}><NotFound what={`${pub} ${number}`}>
          <ButtonLink to={routes.publication(pub)} variant="primary">
            {t("publication.see")}
          </ButtonLink>
        </NotFound></Page>;
  if (!d) {
    return (
      <Page>
        <div className="detail">
          <div className="detail__media"><Skeleton w="100%" h={380} r={3} /></div>
          <div className="detail__main"><Skeleton w="60%" h={36} /><Skeleton w="100%" h={200} /></div>
        </div>
      </Page>
    );
  }

  const jobs = ["i", "t", "l", "c"]
    .map((job) => ({ job, people: d.jobs.filter((j) => j.job === job) }))
    .filter((x) => x.people.length);

  return (
    <Page title={`${d.publicationTitle} ${d.number}`}>
      <Breadcrumbs
        items={[
          { label: t("nav.publications"), to: routes.magazines() },
          { label: countryName(d.countrycode), to: routes.country(d.countrycode) },
          { label: d.publicationTitle, to: routes.publication(d.publicationcode) },
          { label: d.number },
        ]}
      />
      <article className="detail">
        <div className="detail__media">
          <div className="detail__media-sticky">
            <button className="detail__cover" onClick={() => d.img && setZoom(true)} disabled={!d.img} aria-label={t("story.zoom")}>
              <Cover img={d.img} alt={t("issue.cover", { title: `${d.publicationTitle} ${d.number}` })} quality="medium" seed={d.issuecode} eager />
              {d.img && (
                <span className="detail__zoom" aria-hidden>
                  <Maximize2 size={16} />
                </span>
              )}
            </button>
            <div className="issue-nav">
              {d.prev ? (
                <Link className="btn btn--secondary btn--sm" to={routes.issue(d.prev.issuecode, d.publicationcode)} title={t("issue.prevKey")}>
                  <ChevronLeft size={15} />
                  <span>{d.prev.number}</span>
                </Link>
              ) : (
                <span />
              )}
              {d.next && (
                <Link className="btn btn--secondary btn--sm" to={routes.issue(d.next.issuecode, d.publicationcode)} title={t("issue.nextKey")}>
                  <span>{d.next.number}</span>
                  <ChevronRight size={15} />
                </Link>
              )}
            </div>
          </div>
        </div>
        <div className="detail__main">
          <div className="detail__eyebrow">
            <CountryTag code={d.countrycode} link />
          </div>
          <h1 className="detail__title">
            <Link to={routes.publication(d.publicationcode)} className="detail__pub">
              {d.publicationTitle}
            </Link>{" "}
            <span className="num">{d.number}</span>
          </h1>
          {d.title && <p className="detail__subtitle">{d.title}</p>}

          <Facts
            items={[
              [t("issue.date"), formatDate(d.date)],
              [t("issue.pages"), d.pages ? formatNumber(d.pages) : ""],
              [t("issue.price"), formatPrice(d.price)],
              [
                t("issue.publisher"),
                d.publisherName,
              ],
              [t("issue.size"), shortSize(d.size)],
              [t("issue.printrun"), d.printrun],
              [t("issue.attached"), d.attached],
              [t("issue.firsts"), firsts ? t("counts.stories", { count: firsts, n: formatNumber(firsts) }) : ""],
              ...jobs.map(
                (j) =>
                  [
                    t(`issue.jobs.${j.job}`),
                    <span key={j.job}>
                      {j.people.map((p) => p.name).join(", ")}
                    </span>,
                  ] as [string, React.ReactNode],
              ),
            ]}
          />
        </div>
      </article>

      <Section title={t("issue.toc", { count: d.toc.length })}>
        {d.toc.length ? <Toc toc={d.toc} /> : <p className="muted">{t("issue.notIndexed")}</p>}
      </Section>

      {(d.collects.length > 0 || d.collectedIn.length > 0) && (
        <Section title={t("issue.related")}>
          {d.collects.length > 0 && (
            <>
              <h3 className="sub-title">{t("issue.collects")}</h3>
              <ul className="link-list">
                {d.collects.map((c) => (
                  <li key={c.issuecode}>
                    <Link className="link" to={routes.issue(c.issuecode, c.publicationcode)}>
                      {c.title ? `${c.title} ${c.issuecode.slice((c.publicationcode ?? "").length).trim()}` : c.issuecode}
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
          {d.collectedIn.length > 0 && (
            <>
              <h3 className="sub-title">{t("issue.collectedIn")}</h3>
              <ul className="link-list">
                {d.collectedIn.map((c) => (
                  <li key={c.issuecode}>
                    <Link className="link" to={routes.issue(c.issuecode, c.publicationcode)}>
                      {c.title ? `${c.title} ${c.issuecode.slice((c.publicationcode ?? "").length).trim()}` : c.issuecode}
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Section>
      )}

      <InducksNote text={d.comment} />
      <InducksRef code={d.issuecode} href={inducksUrl.issue(d.issuecode)} share={`${d.publicationTitle} ${d.number}`} />

      <Dialog open={zoom} onClose={() => setZoom(false)} title={`${d.publicationTitle} ${d.number}`} size="xl" className="zoom">
        <div className="zoom__body">
          <FullImage img={d.img} alt={t("issue.cover", { title: `${d.publicationTitle} ${d.number}` })} />
        </div>
      </Dialog>
    </Page>
  );
}
