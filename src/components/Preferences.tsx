/** La langue et le pays du visiteur : les deux seuls réglages, au bas de chaque page. */
import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { countries } from "../data/publications";
import { resetLocalizedNames } from "../data/names";
import { LANGUAGES, setLanguage } from "../i18n";
import { useHomeCountry } from "../lib/homeCountry";
import { countryName } from "../lib/inducks";
import { settings } from "../lib/store";
import { Select } from "./ui/Controls";

/** Les pays où paraissent des BD Disney, par ordre alphabétique dans la langue du visiteur. */
export function useCountryOptions() {
  const { i18n } = useTranslation();
  const all = useQuery({ queryKey: ["countries"], queryFn: countries, staleTime: Infinity });
  return useMemo(
    () => (all.data ?? []).map((c) => ({ code: c.code, name: countryName(c.code, c.name) })).sort((a, b) => a.name.localeCompare(b.name)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [all.data, i18n.resolvedLanguage],
  );
}

export function CountrySelect({ value, onChange, label }: { value: string; onChange: (code: string) => void; label: string }) {
  const options = useCountryOptions();
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {!options.some((o) => o.code === value) && <option value={value}>{countryName(value)}</option>}
      {options.map((o) => (
        <option key={o.code} value={o.code}>
          {o.name}
        </option>
      ))}
    </Select>
  );
}

export function Preferences() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const home = useHomeCountry();
  return (
    <div className="prefs">
      <label>
        <span>{t("prefs.language")}</span>
        <Select
          value={i18n.resolvedLanguage}
          onChange={(e) => {
            void setLanguage(e.target.value).then(() => {
              resetLocalizedNames();
              void client.invalidateQueries();
            });
          }}
        >
          {LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </Select>
      </label>
      <label>
        <span>{t("prefs.country")}</span>
        <CountrySelect value={home} onChange={(country) => settings.set({ country })} label={t("prefs.country")} />
      </label>
    </div>
  );
}
