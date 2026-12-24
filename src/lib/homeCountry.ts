import { useTranslation } from "react-i18next";
import i18n from "../i18n";
import { settings } from "./store";

/** Pays « de chez soi », quand le visiteur ne l'a pas choisi : la région de son navigateur (fr-BE), sinon sa langue. */
const LANG_COUNTRY: Record<string, string> = {
  fr: "fr", en: "us", de: "de", it: "it", es: "es", pt: "br", nl: "nl", da: "dk", sv: "se",
  fi: "fi", no: "no", nb: "no", nn: "no", pl: "pl", el: "gr",
};
/**
 * Pays où sont parues au moins quatre des dix histoires les plus publiées du monde. Un Suisse ou un
 * Canadien verrait « jamais publiée ici » partout : il garde le pays de sa langue.
 */
const REGIONS = new Set("au be bg br cl cn cz de dk eg es fi fr gr hr id it mx nl no pl pt ru se us".split(" "));

export function guessCountry(browser: readonly string[], language: string | undefined): string {
  const site = (language || "en").split("-")[0];
  for (const tag of browser) {
    const [lang, ...rest] = tag.toLowerCase().split("-");
    const region = rest.find((x) => x.length === 2);
    // Un site lu en français sur un téléphone allemand reste en France ; un « da-DK » n'a pas de version danoise.
    if (lang !== site && lang in LANG_COUNTRY && ["fr", "en", "de", "it", "es", "pt", "nl"].includes(lang)) continue;
    if (region === "gb") return "uk";
    if (region && REGIONS.has(region)) return region;
    if (LANG_COUNTRY[lang]) return LANG_COUNTRY[lang];
  }
  return LANG_COUNTRY[site] ?? "us";
}

const fromLanguage = (language: string | undefined) => guessCountry(typeof navigator === "undefined" ? [] : (navigator.languages ?? []), language);

export function useHomeCountry(): string {
  const { i18n } = useTranslation();
  const chosen = settings.use((s) => s.country);
  return chosen || fromLanguage(i18n.resolvedLanguage);
}

/** Le même, hors d'un composant. */
export const homeCountry = () => settings.get().country || fromLanguage(i18n.resolvedLanguage);
