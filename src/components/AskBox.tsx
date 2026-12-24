import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight, Search, X } from "lucide-react";
import { routes } from "../lib/routes";

/** Questions d'exemple, dans les noms que connaît le lecteur de chaque langue. */
const EXAMPLES: Record<string, { memory: string; missing: string; issue: string }> = {
  fr: { memory: "Donald cherche des œufs carrés dans les Andes", missing: "Don Rosa jamais publié en France", issue: "Picsou Magazine 300" },
  en: { memory: "Donald looks for square eggs in the Andes", missing: "Romano Scarpa stories never published in the US", issue: "Uncle Scrooge 285" },
  de: { memory: "Donald sucht viereckige Eier in den Anden", missing: "Romano Scarpa nie in Deutschland erschienen", issue: "Lustiges Taschenbuch 100" },
  it: { memory: "Paperino cerca uova quadrate nelle Ande", missing: "storie di Carl Barks mai pubblicate in Italia", issue: "Topolino 3000" },
  es: { memory: "Donald busca huevos cuadrados en los Andes", missing: "Don Rosa nunca publicado en España", issue: "Topolino 3000" },
  pt: { memory: "Donald procura ovos quadrados nos Andes", missing: "Don Rosa nunca publicado no Brasil", issue: "Topolino 3000" },
  nl: { memory: "Donald zoekt vierkante eieren in de Andes", missing: "Don Rosa nooit gepubliceerd in Nederland", issue: "Donald Duck 1952-01" },
};

export function useExamples() {
  const { i18n } = useTranslation();
  return EXAMPLES[(i18n.resolvedLanguage || "en").split("-")[0]] ?? EXAMPLES.en;
}

/** La barre du site : un titre, un nom, un numéro ou une question entière, au même endroit. */
export function AskBox({ value = "", autoFocus = false, size = "md" }: { value?: string; autoFocus?: boolean; size?: "md" | "lg" }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [q, setQ] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setQ(value), [value]);
  return (
    <form
      className={`askbox askbox--${size}`}
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        const text = q.trim();
        if (text) navigate(routes.ask(text));
        else input.current?.focus();
      }}
    >
      <Search size={size === "lg" ? 24 : 20} aria-hidden className="askbox__icon" />
      <input
        ref={input}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t("ask.placeholder")}
        aria-label={t("ask.placeholder")}
        enterKeyHint="search"
        maxLength={400}
        autoComplete="off"
        // Sur la page de résultats, le clavier du téléphone ne s'ouvre pas tout seul.
        autoFocus={autoFocus}
      />
      {q && (
        <button type="button" className="askbox__clear" aria-label={t("common.clear")} onClick={() => { setQ(""); input.current?.focus(); }}>
          <X size={18} />
        </button>
      )}
      <button type="submit" className="askbox__go" aria-label={t("ask.submit")}>
        <span>{t("ask.submit")}</span>
        <ArrowRight size={20} aria-hidden />
      </button>
    </form>
  );
}
