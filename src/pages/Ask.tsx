/**
 * « Demander » : une question en langage courant, et des histoires en réponse. Ce que
 * l'assistant a compris est écrit en toutes lettres, et chaque critère se retire ou se change
 * dans la recherche détaillée : jamais de boîte noire.
 */
import { useMemo, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { FlaskConical, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { Page } from "../components/page";
import { AskBox, useExamples } from "../components/AskBox";
import { StoryList, StoryRowSkeleton } from "../components/stories";
import { WhereToRead } from "../components/WhereToRead";
import { ResultTable } from "../components/ResultTable";
import { InducksText } from "../components/InducksText";
import { ButtonLink } from "../components/ui/Button";
import { Cover } from "../components/ui/Media";
import { Empty, Spinner } from "../components/ui/States";
import { answerOffline, answerQuestion, namedExactly, searchParams, sqlHints, type Answer, type Resolved, type Stage } from "../data/ask";
import { askSql } from "../data/askSql";
import { publicationsByName, series } from "../data/omni";
import { searchStories, hasCriteria, type SearchFilters } from "../data/search";
import { storyCards, storyDetail } from "../data/stories";
import { characterNames } from "../data/names";
import { formatDate, formatNumber } from "../lib/format";
import { countryName, countryNames, kindLabel } from "../lib/inducks";
import { nameKey } from "../lib/text";
import { routes } from "../lib/routes";

/** Correspondance directe avec un nom ou un numéro : montrée tout de suite, sans assistant. */
async function direct(q: string) {
  // Une phrase entière n'est le nom de personne.
  // Un numéro s'ouvre tout seul (answerQuestion) : rien à proposer de plus.
  if (q.split(/\s+/).length > 5 || /\d$/.test(q)) return [];
  const [names, publications, collections] = await Promise.all([namedExactly(q), publicationsByName(q, 1), series(q)]);
  const key = nameKey(q);
  const out: { to: string; label: string; kind: string }[] = [];
  const local = await characterNames(names.characters.map((c) => c.code));
  for (const c of names.characters) out.push({ to: routes.character(c.code), label: local.get(c.code) ?? c.name, kind: "characters" });
  for (const p of names.people) out.push({ to: routes.creator(p.code), label: p.name, kind: "people" });
  for (const p of publications) if (nameKey(p.title) === key) out.push({ to: routes.publication(p.code), label: p.title, kind: "publications" });
  for (const s of collections) if (nameKey(s.name) === key) out.push({ to: routes.subseries(s.code), label: s.name, kind: "series" });
  return out.slice(0, 4);
}

/** Les critères compris, en toutes lettres. */
function Understood({ f, who }: { f: SearchFilters; who: Resolved }) {
  const { t } = useTranslation();
  // Noms dans la langue du visiteur : « Picsou », pas « Uncle Scrooge ».
  const codes = who.characters.map((c) => c.code);
  const local = useQuery({ queryKey: ["ask-names", codes], queryFn: () => characterNames(codes), staleTime: Infinity, enabled: codes.length > 0 });
  const chips: string[] = [];
  if (f.q) chips.push(`“${f.q}”`);
  const kinds = f.kinds ?? [];
  if (kinds.length === 1 || (kinds.length > 1 && !kinds.includes("n"))) chips.push(kinds.map(kindLabel).join(", "));
  for (const c of who.creators) chips.push(c.role === "any" ? c.name : `${c.name} (${t(c.role === "write" ? "search.roleWrite" : "search.roleDraw").toLowerCase()})`);
  for (const c of who.characters) chips.push(local.data?.get(c.code) ?? c.name);
  if (f.from || f.to) chips.push(f.from === f.to ? String(f.from) : `${f.from ?? "…"}–${f.to ?? "…"}`);
  if (f.pagesMin || f.pagesMax) chips.push(t("search.pagesChip", { min: f.pagesMin ?? 1, max: f.pagesMax ?? "∞" }));
  if (f.publishedIn) chips.push(t("search.inChip", { c: countryNames(f.publishedIn) }));
  if (f.notPublishedIn) chips.push(t("search.notinChip", { c: countryNames(f.notPublishedIn) }));
  if (f.sort && f.sort !== "pubs") chips.push(t(`search.sorts.${f.sort}`));
  if (!chips.length) return null;
  return (
    <div className="understood">
      <span className="understood__label">{t("ask.understood")}</span>
      <ul>
        {chips.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      {hasCriteria(f) && (
        <Link className="understood__edit" to={routes.search(searchParams(f))}>
          <SlidersHorizontal size={16} aria-hidden /> {t("ask.edit")}
        </Link>
      )}
    </div>
  );
}

function Unknown({ names }: { names: string[] }) {
  const { t } = useTranslation();
  if (!names.length) return null;
  return (
    <p className="ask-warning">
      <TriangleAlert size={18} aria-hidden /> {t("ask.unknown", { names: names.join(", ") })}
    </p>
  );
}

/** L'histoire retrouvée, en grand : sa page, son résumé, et où la lire. */
function BestStory({ sid }: { sid: number }) {
  const { t, i18n } = useTranslation();
  const story = useQuery({
    queryKey: ["ask-best", sid, i18n.resolvedLanguage],
    queryFn: async () => {
      const [card] = await storyCards([sid]);
      return card ? storyDetail(card.storycode) : null;
    },
    staleTime: Infinity,
  });
  const s = story.data;
  if (!s) return <StoryRowSkeleton n={1} />;
  const lang = (i18n.resolvedLanguage || "en").split("-")[0];
  const desc = s.descriptions.find((d) => d.lang === lang) ?? s.descriptions.find((d) => d.lang === "en") ?? s.descriptions[0];
  return (
    <article className="best">
      <Link to={routes.story(s.storycode)} className="best__cover" tabIndex={-1} aria-hidden>
        <Cover img={s.img} alt="" quality="medium" seed={s.storycode} eager />
      </Link>
      <div className="best__text">
        <h2 className="best__title">
          <Link to={routes.story(s.storycode)}>{s.title || s.storycode}</Link>
        </h2>
        <p className="muted">{[s.original, s.people.slice(0, 2).map((p) => p.name).join(", "), s.date?.slice(0, 4)].filter(Boolean).join(" · ")}</p>
        {desc && <InducksText text={desc.text} className="best__desc" />}
        <WhereToRead sid={s.sid} total={s.pubs} compact />
        <div>
          <ButtonLink to={routes.story(s.storycode)} variant="primary">
            {t("home.dailyOpen")}
          </ButtonLink>
        </div>
      </div>
    </article>
  );
}

function StatsAnswer({ q, who }: { q: string; who: Resolved }) {
  const { t } = useTranslation();
  const hints = sqlHints(who);
  const res = useQuery({
    queryKey: ["ask-sql", q, hints],
    queryFn: ({ signal }) => askSql(q, { hints, signal }),
    staleTime: Infinity,
    retry: false,
  });
  if (res.isPending) return <Thinking label={t("ask.counting")} />;
  // De qui parle le tableau : un homonyme se voit tout de suite.
  const about = (
    <>
      {(who.characters.length > 0 || who.creators.length > 0) && <Understood f={{}} who={who} />}
      <Unknown names={who.unknown} />
    </>
  );
  const a = res.data;
  if (!a?.result?.rows.length) {
    return (
      <>
      {about}
      <Empty title={t("ask.noStats")} action={a && <ButtonLink to={`${routes.lab()}?sql=${encodeURIComponent(a.sql)}`}>{t("ask.openLab").replace(/^./, (c) => c.toUpperCase())}</ButtonLink>}>
        {t("ask.noStatsHint")}
      </Empty>
      </>
    );
  }
  return (
    <div className="ask-stats">
      {about}
      <ResultTable result={a.result} friendly />
      <p className="muted ask-stats__note">
        {t("ask.checkSql")}{" "}
        <Link className="link" to={`${routes.lab()}?sql=${encodeURIComponent(a.sql)}`}>
          <FlaskConical size={14} aria-hidden /> {t("ask.openLab")}
        </Link>
      </p>
    </div>
  );
}

function Thinking({ label }: { label: string }) {
  return (
    <p className="ask-thinking" role="status">
      <Spinner size={18} /> {label}
    </p>
  );
}

function Result({ q, a }: { q: string; a: Answer }) {
  const { t } = useTranslation();
  if (a.type === "story") return <Navigate to={routes.story(a.storycode)} replace />;
  if (a.type === "issues") {
    // Un seul numéro porte ce nom : autant l'ouvrir.
    if (a.sure) return <Navigate to={routes.issue(a.issues[0].issuecode, a.issues[0].publicationcode)} replace />;
    if (!a.issues.length) return <Empty title={t("ask.noIssue", { what: a.what })}>{t("ask.noIssueHint")}</Empty>;
    return (
      <>
      {a.of && (
        <p className="ask-verdict">
          <Link to={routes.publication(a.of.code)}>{a.of.title}</Link>
        </p>
      )}
      <div className="ask-issues">
        {a.issues.map((i, n) => (
          <Link key={i.issuecode} to={routes.issue(i.issuecode, i.publicationcode)} className={n ? "ask-issue" : "ask-issue ask-issue--first"}>
            <Cover img={i.img} alt="" quality="medium" seed={i.issuecode} eager={!n} />
            <span>
              <strong>
                {i.publicationTitle} {i.number}
              </strong>
              <small>{[countryName(i.publicationcode.split("/")[0]), formatDate(i.date)].filter(Boolean).join(", ")}</small>
            </span>
          </Link>
        ))}
      </div>
      </>
    );
  }
  if (a.type === "stats") return <StatsAnswer q={q} who={a.resolved} />;
  if (a.type === "memory") {
    const [first, ...rest] = a.sids;
    return (
      <>
        <div className="ask-head">
          <p className="ask-verdict">{t(a.best ? "ask.found" : "ask.maybe")}</p>
          <Understood f={a.resolved.filters} who={a.resolved} />
          <Unknown names={a.resolved.unknown} />
        </div>
        <BestStory sid={first} />
        {rest.length > 0 && (
          <section className="section">
            <h2>{t("ask.others")}</h2>
            <StoryList sids={rest.slice(0, 5)} />
          </section>
        )}
      </>
    );
  }
  if (!hasCriteria(a.filters)) {
    return (
      <>
        <Unknown names={a.resolved.unknown} />
        <PlainSearch q={q} />
      </>
    );
  }
  return (
    <>
      <div className="ask-head">
        <p className="ask-verdict">{a.total ? t(a.capped ? "search.countCapped" : "search.count", { count: a.total, n: formatNumber(a.total) }) : t("search.noResults")}</p>
        <Understood f={a.filters} who={a.resolved} />
        <Unknown names={a.resolved.unknown} />
      </div>
      {a.total > 0 ? <StoryList sids={a.sids} /> : <p className="muted">{t("ask.noneHint")}</p>}
      {a.total > a.sids.length && (
        <div>
          <ButtonLink to={routes.search(searchParams(a.filters))} variant="primary">
            {t("ask.seeAll", { n: formatNumber(a.total) })}
          </ButtonLink>
        </div>
      )}
    </>
  );
}

/** Sans assistant : les mots de la question, cherchés dans les titres puis dans les résumés. */
function PlainSearch({ q, note }: { q: string; note?: string }) {
  const { t } = useTranslation();
  const res = useQuery({
    queryKey: ["ask-plain", q],
    queryFn: async () => {
      const titles = await searchStories({ q, sort: "pubs" }, 0, 24);
      return titles.total ? titles : searchStories({ q, inDescriptions: true, sort: "pubs" }, 0, 24);
    },
    staleTime: Infinity,
  });
  return (
    <>
      {note && <p className="ask-warning">{note}</p>}
      {!res.data ? <StoryRowSkeleton n={5} /> : res.data.total ? <StoryList sids={res.data.sids} /> : <Empty title={t("search.noResults")}>{t("ask.noneHint")}</Empty>}
    </>
  );
}

export default function Ask() {
  const { t, i18n } = useTranslation();
  const [params] = useSearchParams();
  const q = (params.get("q") ?? "").trim();
  const examples = useExamples();
  const quick = useQuery({ queryKey: ["ask-direct", q], queryFn: () => direct(q), staleTime: Infinity, enabled: !!q });
  const answer = useQuery({
    queryKey: ["ask", q, i18n.resolvedLanguage],
    queryFn: async ({ signal }) => {
      setStage("reading");
      try {
        return await answerQuestion(q, signal, setStage);
      } catch (err) {
        // Sans assistant, les noms et les numéros se reconnaissent quand même.
        const known = signal.aborted ? null : await answerOffline(q);
        if (!known) throw err;
        return known;
      }
    },
    enabled: !!q,
    // Une réponse de secours se redemande au prochain passage : l'assistant est peut-être revenu.
    staleTime: (query) => (query.state.data?.offline ? 0 : Infinity),
    retry: false,
  });
  const [stage, setStage] = useState<Stage>("reading");
  const samples = useMemo(() => [examples.memory, examples.missing, examples.issue], [examples]);

  return (
    <Page title={q || t("ask.title")}>
      <header className="ask-top">
        <h1 className={q ? "sr-only" : undefined}>{t("ask.title")}</h1>
        <AskBox value={q} autoFocus={!q} />
      </header>
      {quick.data && quick.data.length > 0 && (
        <ul className="ask-direct">
          {quick.data.map((d) => (
            <li key={d.to}>
              <Link to={d.to}>
                <strong>{d.label}</strong> <span className="muted">{t(`palette.groups.${d.kind}`)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {!q ? (
        <div className="ask-samples">
          <p>{t("ask.lead")}</p>
          <ul>
            {samples.map((s) => (
              <li key={s}>
                <Link to={routes.ask(s)}>{s}</Link>
              </li>
            ))}
          </ul>
        </div>
      ) : answer.isPending || quick.isPending ? (
        <>
          <Thinking label={t(stage === "reading" ? "ask.thinking" : "ask.searching")} />
          <StoryRowSkeleton n={5} />
        </>
      ) : answer.isError ? (
        <PlainSearch q={q} note={t("ask.offline")} />
      ) : (
        <>
          {answer.data.offline && <p className="ask-warning">{t("ask.offline")}</p>}
          <Result key={q} q={q} a={answer.data} />
        </>
      )}
    </Page>
  );
}
