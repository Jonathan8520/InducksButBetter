import { useTranslation } from "react-i18next";
import { ArrowUpRight } from "lucide-react";
import { DUCKDLE } from "../lib/duckdle";

/** Duckdle, le site frère, avec ses quatre encres. */
export function DuckdlePromo() {
  const { t } = useTranslation();
  return (
    <a className="duckdle" href={DUCKDLE} target="_blank" rel="noopener">
      <span className="duckdle__inks" aria-hidden>
        <i /> <i /> <i /> <i />
      </span>
      <span className="duckdle__text">
        <strong>{t("duckdle.title")}</strong>
        <span>{t("duckdle.text")}</span>
      </span>
      <span className="duckdle__go">
        {t("duckdle.go")} <ArrowUpRight size={18} aria-hidden />
      </span>
    </a>
  );
}
