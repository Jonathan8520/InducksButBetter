import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Maximize2 } from "lucide-react";
import { Facts, Page, Section } from "../components/page";
import { InducksNote, InducksText } from "../components/InducksText";
import { InducksRef } from "../components/InducksRef";
import { WhereToRead } from "../components/WhereToRead";
import { Cover, FullImage } from "../components/ui/Media";
import { CreatorAvatar } from "../components/people";
import { CountryTag, KindTag } from "../components/ui/Badges";
import { Disclosure, Segmented } from "../components/ui/Controls";
import { Dialog } from "../components/ui/Overlay";
import { ErrorState, NotFound, Skeleton } from "../components/ui/States";
import { storyDetail, storyPublications, type Publication } from "../data/stories";
import { decodeSegment, inducksUrl, routes } from "../lib/routes";
import { formatDate, formatNumber } from "../lib/format";
import { countryName, dataLanguages, languageName, rolesLabel } from "../lib/inducks";
import { useHomeCountry } from "../lib/homeCountry";
import { nameKey } from "../lib/text";
import { recordVisit } from "../lib/visits";

function StorySkeleton() {
  return (
    <div className="detail">
      <div className="detail__media">
        <Skeleton w="100%" h={380} r={3} />
      </div>
      <div className="detail__main">
        <Skeleton w={120} h={14} />
        <Skeleton w="70%" h={36} />
        <Skeleton w="40%" h={16} />
        <Skeleton w="100%" h={120} />
      </div>
    </div>
  );
}

/** « partie 2 », ou « 12 parties » quand le numéro la publie en entier par morceaux. */
function partsLabel(parts: string[], t: TFunction): string {
  return parts.length === 1 ? t("story.part", { n: parts[0] }) : t("story.parts", { count: parts.length });
}

/** Longue liste tronquée, dépliable d'un clic. */
function LongList<T>({ items, render, className = "pub-list", max = 25 }: { items: T[]; render: (item: T) => React.ReactNode; className?: string; max?: number }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, max);
  return (
    <>
      <ul className={className}>{shown.map(render)}</ul>
      {items.length > max && !all && (
        <button className="more-btn" onClick={() => setAll(true)}>
          {t("common.showAll", { n: formatNumber(items.length) })}
        </button>
      )}
    </>
  );
}

function Publications({ sid, total }: { sid: number; total: number }) {
  const { t } = useTranslation();
  const [view, setView] = useState<"country" | "date">("country");
  const home = useHomeCountry();
  const pubs = useQuery({ queryKey: ["story-pubs", sid], queryFn: () => storyPublications(sid), staleTime: Infinity });
  const groups = useMemo(() => {
    const list = pubs.data ?? [];
    const by = new Map<string, Publication[]>();
    for (const p of list) {
      const arr = by.get(p.countrycode) ?? [];
      arr.push(p);
      by.set(p.countrycode, arr);
    }
    for (const arr of by.values()) arr.sort((a, b) => (a.date || "9").localeCompare(b.date || "9"));
    // Le pays du visiteur d'abord (où la lire chez soi), puis les plus nombreux.
    return [...by.entries()].sort(
      (a, b) => Number(b[0] === home) - Number(a[0] === home) || b[1].length - a[1].length,
    );
  }, [pubs.data, home]);
  const chrono = useMemo(
    () => [...(pubs.data ?? [])].sort((a, b) => (a.date || "9").localeCompare(b.date || "9")),
    [pubs.data],
  );
  if (!total) return null;
  const Row = ({ p }: { p: Publication }) => (
    <li className="pub-row">
      <span className="pub-row__date num">{formatDate(p.date, "short") || "—"}</span>
      <span className="pub-row__main">
        <Link to={routes.issue(p.issuecode, p.publicationcode)} className="pub-row__issue">
          {p.publicationTitle} <span className="num">{p.issuecode.slice(p.publicationcode.length).trim()}</span>
        </Link>
        {p.title && <span className="pub-row__title">{p.title}</span>}
      </span>
      <span className="pub-row__side">
        {p.parts.length > 0 && <span className="muted">{partsLabel(p.parts, t)}</span>}
      </span>
    </li>
  );

  return (
    <Section
      id="publications"
      title={[t("story.publications", { count: total, n: formatNumber(total) }), groups.length > 1 && t("story.inCountries", { count: groups.length, n: formatNumber(groups.length) })].filter(Boolean).join(" ")}
      aside={
        <Segmented
          label={t("story.groupBy")}
          value={view}
          onChange={setView}
          items={[
            { value: "country", label: t("story.byCountry") },
            { value: "date", label: t("story.byDate") },
          ]}
        />
      }
    >
      {pubs.isError && <ErrorState error={pubs.error} retry={() => pubs.refetch()} />}
      {!pubs.data && !pubs.isError && <Skeleton w="100%" h={160} />}
      {pubs.data && view === "country" && (
        <div className="pub-groups">
          {groups.map(([cc, list], i) => (
            <Disclosure
              // Changer de pays dans « Où la lire » rouvre la liste sur le nouveau.
              key={`${cc} ${cc === home}`}
              defaultOpen={i === 0 || groups.length <= 2}
              title={
                <>
                  <CountryTag code={cc} decorative />
                  <span>{countryName(cc)}</span>
                </>
              }
              meta={
                <span className="num">
                  {formatNumber(list.length)}
                  {list.find((x) => x.date) ? `, ${t("story.since", { year: list.find((x) => x.date)!.date.slice(0, 4) })}` : ""}
                </span>
              }
            >
              <LongList items={list} render={(p) => <Row key={p.issuecode + p.pos} p={p} />} />
            </Disclosure>
          ))}
        </div>
      )}
      {pubs.data && view === "date" && (
        <LongList
          className="pub-list pub-list--flat"
          items={chrono}
          render={(p) => (
            <li key={p.issuecode + p.pos} className="pub-row">
              <span className="pub-row__date num">{formatDate(p.date, "short") || "—"}</span>
              <span className="pub-row__main">
                <span className="pub-row__issue-line">
                  <CountryTag code={p.countrycode} />
                  <Link to={routes.issue(p.issuecode, p.publicationcode)} className="pub-row__issue">
                    {p.publicationTitle} <span className="num">{p.issuecode.slice(p.publicationcode.length).trim()}</span>
                  </Link>
                </span>
                {p.title && <span className="pub-row__title">{p.title}</span>}
              </span>
              <span className="pub-row__side">
                {p.parts.length > 0 && <span className="muted">{partsLabel(p.parts, t)}</span>}
              </span>
            </li>
          )}
        />
      )}
    </Section>
  );
}

/** Les autres titres sous lesquels l'histoire a paru dans la langue du visiteur : le sien peut-être. */
function AlsoKnownAs({ sid, title, original }: { sid: number; title: string; original: string | null }) {
  const { t } = useTranslation();
  const [lang] = dataLanguages();
  const pubs = useQuery({ queryKey: ["story-pubs", sid], queryFn: () => storyPublications(sid), staleTime: Infinity });
  const titles = useMemo(() => {
    const seen = new Map([title, original ?? ""].map((x) => [nameKey(x), ""]));
    for (const p of pubs.data ?? []) if (p.lang === lang && p.title && !seen.has(nameKey(p.title))) seen.set(nameKey(p.title), p.title);
    return [...seen.values()].filter(Boolean);
  }, [pubs.data, lang, title, original]);
  if (!titles.length) return null;
  return (
    <p className="detail__subtitle">
      {t("story.alsoTitled")} <em>{titles.slice(0, 6).join(", ")}</em>
    </p>
  );
}

export default function Story() {
  const { t, i18n } = useTranslation();
  const code = decodeSegment(useParams().code ?? "");
  const [zoom, setZoom] = useState(false);
  const q = useQuery({ queryKey: ["story", code, i18n.resolvedLanguage], queryFn: () => storyDetail(code), staleTime: Infinity });
  const s = q.data;

  useEffect(() => {
    if (s) recordVisit({ kind: "story", code: s.storycode, label: s.title || s.storycode, href: routes.story(s.storycode) });
  }, [s]);

  if (q.isError) return <Page><ErrorState error={q.error} retry={() => q.refetch()} /></Page>;
  if (q.data === null) return <Page title={code}><NotFound what={code} /></Page>;
  if (!s) return <Page title={code}><StorySkeleton /></Page>;

  const lang = (i18n.resolvedLanguage || "en").split("-")[0];
  const desc = s.descriptions.find((d) => d.lang === lang) ?? s.descriptions.find((d) => d.lang === "en") ?? s.descriptions[0];
  const otherTitles = s.titles
    .filter((x) => x.title !== s.title && x.title !== s.original)
    .sort((a, b) => a.lang.localeCompare(b.lang));
  // Les codes des résumés (« DD », « HDL ») en toutes lettres.
  const names = new Map(s.characters.map((c) => [c.code, c.name]));

  return (
    <Page title={s.title || s.storycode}>
      <article className="detail">
        <div className="detail__media">
          <div className="detail__media-sticky">
            <button className="detail__cover" onClick={() => s.img && setZoom(true)} disabled={!s.img} aria-label={t("story.zoom")}>
              <Cover img={s.img} alt={t("story.firstPage", { title: s.title })} quality="medium" seed={s.storycode} eager />
              {s.img && (
                <span className="detail__zoom" aria-hidden>
                  <Maximize2 size={16} />
                </span>
              )}
            </button>
          </div>
        </div>

        <div className="detail__main">
          {s.kind !== "n" && (
            <div className="detail__eyebrow">
              <KindTag kind={s.kind} />
            </div>
          )}
          <h1 className="detail__title">{s.title || t("story.untitled")}</h1>
          {s.original && (
            <p className="detail__subtitle">
              {t("story.originalTitle")} <em>{s.original}</em>
            </p>
          )}
          {s.pubs > 0 && <AlsoKnownAs sid={s.sid} title={s.title} original={s.original} />}

          {s.people.length > 0 && (
            <ul className="credits">
              {s.people.map((p) => (
                <li key={p.code}>
                  <Link to={routes.creator(p.code)} className="credit">
                    <CreatorAvatar name={p.name} code={p.code} size={36} />
                    <span>
                      <strong>{p.name}</strong>
                      <small>{rolesLabel(p.roles)}</small>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}

          {desc && (
            <Section title={t("story.summary")} aside={desc.lang !== lang ? <span className="muted">{languageName(desc.lang)}</span> : undefined}>
              <InducksText text={desc.text} names={names} lang={desc.lang} className="lead-text" />
              {s.descriptions.length > 1 && (
                <Disclosure title={t("story.otherDescriptions", { count: s.descriptions.length - 1 })}>
                  <dl className="lang-list">
                    {s.descriptions
                      .filter((d) => d !== desc)
                      .map((d) => (
                        <div key={d.lang}>
                          <dt>{languageName(d.lang)}</dt>
                          <dd>
                            <InducksText text={d.text} names={names} />
                          </dd>
                        </div>
                      ))}
                  </dl>
                </Disclosure>
              )}
            </Section>
          )}

          <WhereToRead sid={s.sid} total={s.pubs} kind={s.kind} />

          {s.characters.length > 0 && (
            <Section title={t("story.characters", { count: s.characters.length })}>
              <ul className="tag-cloud">
                {s.characters.map((c) => (
                  <li key={c.code}>
                    <Link to={routes.character(c.code)} title={c.comment ?? undefined}>
                      {c.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          <Facts
            items={[
              [
                t("story.firstPublished"),
                s.firstIssue ? (
                  <span className="fact-stack">
                    <span>{formatDate(s.date)}</span>
                    <Link className="link" to={routes.issue(s.firstIssue.issuecode, s.firstIssue.publicationcode)}>
                      {s.firstIssue.title}
                    </Link>
                  </span>
                ) : (
                  formatDate(s.date)
                ),
              ],
              [t("story.pages"), s.pages ? t("story.pagesN", { n: s.pages }) : ""],
              [
                t("story.series"),
                s.subseries.length ? (
                  <span className="inline-list">
                    {s.subseries.map((x) => (
                      <Link key={x.code} className="link" to={routes.subseries(x.code)}>
                        {x.name}
                      </Link>
                    ))}
                  </span>
                ) : (
                  ""
                ),
              ],
              [
                t("story.partOf"),
                s.partOf ? (
                  <Link className="link" to={routes.story(s.partOf.storycode)}>
                    {s.partOf.title || s.partOf.storycode}
                    {s.partOf.part ? `, ${t("story.part", { n: s.partOf.part })}` : ""}
                  </Link>
                ) : (
                  ""
                ),
              ],
            ]}
          />


          {s.parts.length > 0 && (
            <Section title={t("story.parts", { count: s.parts.length })}>
              <ol className="parts">
                {s.parts.map((p) => (
                  <li key={p.sid}>
                    <span className="parts__n num">{p.part}</span>
                    <Link className="link" to={routes.story(p.storycode)}>
                      {p.title || p.storycode}
                    </Link>
                  </li>
                ))}
              </ol>
            </Section>
          )}
        </div>
      </article>

      <Publications sid={s.sid} total={s.pubs} />

      {(otherTitles.length > 0 || s.refs.length > 0 || s.comment || s.links.length > 0) && (
        <div className="more-details">
          {otherTitles.length > 0 && (
            <Disclosure title={t("story.titles", { count: otherTitles.length })}>
              <dl className="titles">
                {otherTitles.map((x) => (
                  <div key={x.lang}>
                    <dt>{languageName(x.lang)}</dt>
                    <dd>{x.title}</dd>
                  </div>
                ))}
              </dl>
            </Disclosure>
          )}
          {(["out", "in"] as const).map((dir) => {
            const list = s.refs.filter((r) => r.dir === dir);
            if (!list.length) return null;
            return (
              <Disclosure key={dir} title={t(`story.ref.${dir}`)} meta={<span className="num">{formatNumber(list.length)}</span>}>
                <LongList
                  className="ref-list"
                  max={12}
                  items={list}
                  render={(r) => (
                    <li key={r.sid + (r.reason ?? "")}>
                      <Link className="link" to={routes.story(r.storycode)}>
                        {r.title || r.storycode}
                      </Link>
                      {r.reason && r.reason !== "unknown" && <span className="muted">{r.reason}</span>}
                    </li>
                  )}
                />
              </Disclosure>
            );
          })}
          <InducksNote text={s.comment} />
          {s.links.length > 0 && (
            <ul className="link-list">
              {s.links.map((l) => (
                <li key={l.url}>
                  <a className="link" href={l.url} target="_blank" rel="noreferrer">
                    {l.name ?? l.site}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <InducksRef code={s.storycode} href={inducksUrl.story(s.storycode)} share={s.title || s.storycode} />

      <Dialog open={zoom} onClose={() => setZoom(false)} title={s.title} size="xl" className="zoom">
        <div className="zoom__body">
          <FullImage img={s.img} alt={t("story.firstPage", { title: s.title })} />
        </div>
      </Dialog>
    </Page>
  );
}
