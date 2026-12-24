import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { motion, useReducedMotion } from "motion/react";
import { Dices } from "lucide-react";
import { Page, Section } from "../components/page";
import { Cover } from "../components/ui/Media";
import { Skeleton, ErrorState } from "../components/ui/States";
import { Button, ButtonLink } from "../components/ui/Button";
import { AskBox, useExamples } from "../components/AskBox";
import { DuckdlePromo } from "../components/DuckdlePromo";
import { InducksText } from "../components/InducksText";
import { IssueShelf } from "../components/IssueShelf";
import { dbInfo, newsstand, storyOfTheDay, today } from "../data/home";
import { latestIssues } from "../data/issues";
import { randomStory, storyDetail } from "../data/stories";
import { routes } from "../lib/routes";
import { formatDate, formatNumber } from "../lib/format";
import { countryName, rolesLabel } from "../lib/inducks";
import { useHomeCountry } from "../lib/homeCountry";

function Hero() {
  const { t } = useTranslation();
  const examples = useExamples();
  const reduce = useReducedMotion();
  const info = useQuery({ queryKey: ["dbinfo"], queryFn: dbInfo, staleTime: Infinity });
  const country = useHomeCountry();
  const covers = useQuery({
    queryKey: ["latest", country, 18],
    queryFn: () => latestIssues(country, 18),
    staleTime: Infinity,
  });
  const stats = info.data?.stats;
  const shown = (covers.data ?? []).filter((c) => c.img).slice(0, 5);

  const samples = [
    ["memory", examples.memory],
    ["missing", examples.missing],
    ["issue", examples.issue],
  ] as const;

  return (
    <section className="hero">
      <div className="hero__text">
        <h1 className="hero__title">{t("home.title")}</h1>
        <AskBox size="lg" />
        <ul className="hero__samples">
          {samples.map(([key, q]) => (
            <li key={key}>
              <Link to={routes.ask(q)}>
                <small>{t(`home.do.${key}`)}</small>
                <span>{q}</span>
              </Link>
            </li>
          ))}
        </ul>
        <p className="hero__lead">
          {stats
            ? t("home.lead", {
                stories: formatNumber(stats.stories),
                strips: formatNumber(stats.strips),
                issues: formatNumber(stats.issues),
              })
            : t("home.leadLoading")}{" "}
          <Link to={routes.search()}>{t("nav.search")}</Link>
        </p>
      </div>
      <div className="hero__covers" aria-hidden>
        {shown.length === 0 && covers.isLoading && (
          <div className="hero__fan">
            {[0, 1, 2].map((i) => (
              <div className="hero__fan-item" key={i} style={{ ["--i" as string]: i - 1 }}>
                <Skeleton w="100%" h="100%" r={3} />
              </div>
            ))}
          </div>
        )}
        {shown.length > 0 && (
          <div className="hero__fan">
            {shown.map((c, i) => {
              const offset = i - (shown.length - 1) / 2;
              return (
                <motion.div
                  key={c.issuecode}
                  className="hero__fan-item"
                  style={{ ["--i" as string]: offset, zIndex: 10 - Math.abs(Math.round(offset)) }}
                  initial={reduce ? false : { opacity: 0, y: 40, rotate: 0 }}
                  animate={{ opacity: 1, y: 0, rotate: offset * 6 }}
                  transition={{ type: "spring", stiffness: 140, damping: 18, delay: 0.08 * i }}
                >
                  <Link to={routes.issue(c.issuecode, c.publicationcode)} tabIndex={-1}>
                    <Cover img={c.img} alt="" quality="medium" seed={c.issuecode} eager />
                  </Link>
                </motion.div>
              );
            })}
          </div>
        )}
        {shown.length > 0 && (
          <p className="hero__caption">
            {t("home.coversCaption", { country: countryName(country) })}
          </p>
        )}
      </div>
    </section>
  );
}

/** L'histoire du jour : une grande histoire tirée chaque jour, avec sa première page. */
function Daily() {
  const { t, i18n } = useTranslation();
  const day = today();
  const code = useQuery({ queryKey: ["daily", day, i18n.resolvedLanguage], queryFn: () => storyOfTheDay(day), staleTime: Infinity });
  const story = useQuery({
    queryKey: ["story", code.data, i18n.resolvedLanguage],
    queryFn: () => storyDetail(code.data as string),
    enabled: !!code.data,
    staleTime: Infinity,
  });
  const navigate = useNavigate();
  const [rolling, setRolling] = useState(false);
  const another = async () => {
    setRolling(true);
    try {
      const picked = await randomStory();
      if (picked) navigate(routes.story(picked));
    } finally {
      setRolling(false);
    }
  };
  const s = story.data;
  if (code.isError || story.isError || code.data === null) return null;
  const lang = (i18n.resolvedLanguage || "en").split("-")[0];
  const desc = s ? (s.descriptions.find((d) => d.lang === lang) ?? s.descriptions.find((d) => d.lang === "en")) : undefined;
  return (
    <Section id="daily" title={t("home.daily")} aside={<span className="muted">{formatDate(day)}</span>}>
      {!s ? (
        <div className="daily">
          <Skeleton w="100%" h={240} />
          <div className="daily__text">
            <Skeleton w="60%" h={28} />
            <Skeleton w="40%" h={16} />
            <Skeleton w="100%" h={90} />
          </div>
        </div>
      ) : (
        <article className="daily">
          <Link to={routes.story(s.storycode)} className="daily__cover" tabIndex={-1} aria-hidden>
            <Cover img={s.img} alt="" quality="medium" seed={s.storycode} />
          </Link>
          <div className="daily__text">
            <p className="daily__meta">
              {s.date && <span>{s.date.slice(0, 4)}</span>}
              {s.pages && <span>{t("story.pagesN", { n: s.pages })}</span>}
            </p>
            <h3 className="daily__title">
              <Link to={routes.story(s.storycode)}>{s.title || s.storycode}</Link>
            </h3>
            {s.original && <p className="daily__original">{s.original}</p>}
            {s.people.length > 0 && (
              <p className="daily__credits">
                {s.people.slice(0, 3).map((p, i) => (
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
            {desc && <InducksText text={desc.text} names={new Map(s.characters.map((c) => [c.code, c.name]))} className="daily__desc" />}
            <div className="daily__actions">
              <ButtonLink to={routes.story(s.storycode)} variant="secondary">
                {t("home.dailyOpen")}
              </ButtonLink>
              <Button variant="ghost" icon={<Dices size={17} />} onClick={another} disabled={rolling}>
                {t("home.random")}
              </Button>
            </div>
          </div>
        </article>
      )}
    </Section>
  );
}

function Latest() {
  const { t } = useTranslation();
  const country = useHomeCountry();
  const list = useQuery({ queryKey: ["latest", country, 18], queryFn: () => latestIssues(country, 18), staleTime: Infinity });
  return (
    <Section
      id="latest"
      title={t("home.latest", { country: countryName(country) })}
      aside={
        <Link className="link" to={routes.magazines()}>
          {t("home.allMagazines")}
        </Link>
      }
    >
      {list.isError ? <ErrorState error={list.error} retry={() => list.refetch()} /> : <IssueShelf list={list.data} />}
    </Section>
  );
}

/** Le même mois, il y a vingt, trente, quarante, cinquante ans : le kiosque de son enfance. */
function Newsstand() {
  const { t, i18n } = useTranslation();
  const country = useHomeCountry();
  const list = useQuery({ queryKey: ["newsstand", country, today().slice(0, 7)], queryFn: () => newsstand(country), staleTime: Infinity });
  if (!list.data?.length) return null;
  const month = new Intl.DateTimeFormat(i18n.resolvedLanguage, { month: "long" }).format(new Date());
  const ages = [...new Set(list.data.map((x) => x.age))];
  return (
    <Section id="newsstand" title={t("home.newsstand", { month })}>
      <div className="newsstand">
        {ages.map((age) => (
          <div key={age}>
            <h3>{t("home.yearsAgo", { n: age })}</h3>
            <IssueShelf list={list.data.filter((x) => x.age === age)} />
          </div>
        ))}
      </div>
    </Section>
  );
}

export default function Home() {
  return (
    <Page>
      <Hero />
      <Daily />
      <Latest />
      <Newsstand />
      <DuckdlePromo />
    </Page>
  );
}
