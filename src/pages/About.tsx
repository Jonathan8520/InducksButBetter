import { Trans, useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Page, PageHead, Section } from "../components/page";
import { Empty } from "../components/ui/States";
import { ButtonLink } from "../components/ui/Button";
import { ReportLink } from "../components/ReportDialog";
import { dbInfo } from "../data/home";
import { formatDate } from "../lib/format";
import { DUCKDLE } from "../lib/duckdle";
import { routes } from "../lib/routes";

/** Un lien au milieu d'une phrase traduite : « … <a>inducks.org</a> … ». */
function Text({ k, href, values }: { k: string; href?: string; values?: Record<string, string> }) {
  return <Trans i18nKey={k} values={values} components={{ a: <a href={href} target="_blank" rel="noreferrer" /> }} />;
}

export default function About() {
  const { t } = useTranslation();
  const info = useQuery({ queryKey: ["dbinfo"], queryFn: dbInfo, staleTime: Infinity });
  return (
    <Page title={t("about.title")}>
      <PageHead title={t("about.title")} lead={t("about.lead")} />
      <div className="prose measure about">
        <p>
          {t("about.who")} <ReportLink />
        </p>
        <Section title={t("about.dataTitle")}>
          <p>
            <Text k="about.data" href="https://inducks.org" />{" "}
            {info.data && t("about.date", { date: formatDate(info.data.dump ?? info.data.built) })}
          </p>
          <p>{t("about.fix")}</p>
          <p>
            <Text k="about.images" href="https://duckdatabase.org" />
          </p>
          <p>{t("about.photos")}</p>
          <p>
            {t("about.links")} <code>inducks.org/story.php?c=W+OS++386-02</code> → <code>{window.location.host}/story.php?c=W+OS++386-02</code>
          </p>
        </Section>
        <Section title={t("about.privacyTitle")}>
          <p>{t("about.privacy")}</p>
        </Section>
        <Section title={t("about.creditsTitle")}>
          <p>
            <Text k="about.credits" href="https://github.com/WizyxGH/InducksButBetter" />
          </p>
          <p>
            <Text k="about.source" href="https://github.com/Jonathan8520/InducksButBetter" />
          </p>
          <p>
            <Text k="about.duckdle" href={DUCKDLE} />
          </p>
          <p>{t("about.disclaimer")}</p>
        </Section>
      </div>
    </Page>
  );
}

export function NotFoundPage() {
  const { t } = useTranslation();
  return (
    <Page title={t("errors.pageNotFound")}>
      <h1 className="sr-only">{t("errors.pageNotFound")}</h1>
      <Empty
        title={t("errors.pageNotFound")}
        action={
          <>
            <ButtonLink to={routes.home()} variant="primary">
              {t("nav.home")}
            </ButtonLink>
            <ButtonLink to={routes.ask()} variant="secondary">
              {t("nav.ask")}
            </ButtonLink>
          </>
        }
      >
        {t("errors.pageNotFoundBody")}
      </Empty>
    </Page>
  );
}
