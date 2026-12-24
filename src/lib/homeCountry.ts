import { useTranslation } from "react-i18next";
import i18n from "../i18n";
import { settings } from "./store";

/** Pays « de chez soi » déduit de la langue, quand le visiteur n'en a pas choisi. */
const LANG_COUNTRY: Record<string, string> = {
  fr: "fr", en: "us", de: "de", it: "it", es: "es", pt: "br", nl: "nl", da: "dk", sv: "se",
  fi: "fi", no: "no", nb: "no", pl: "pl", el: "gr",
};

const fromLanguage = (language: string | undefined) => LANG_COUNTRY[(language || "en").split("-")[0]] || "us";

export function useHomeCountry(): string {
  const { i18n } = useTranslation();
  const chosen = settings.use((s) => s.country);
  return chosen || fromLanguage(i18n.resolvedLanguage);
}

/** Le même, hors d'un composant. */
export const homeCountry = () => settings.get().country || fromLanguage(i18n.resolvedLanguage);
