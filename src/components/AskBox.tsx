/**
 * La barre du site, la seule : un titre, un nom, un numéro ou une question entière. Pendant la
 * frappe, elle propose les fiches qui correspondent ; Entrée pose la question telle quelle.
 */
import { useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ArrowRight, Bird, Clock, Library, PenLine, Search, X } from "lucide-react";
import { suggest, type Suggestion } from "../data/omni";
import { formatNumber, year } from "../lib/format";
import { countryName, kindLabel } from "../lib/inducks";
import { routes } from "../lib/routes";
import { recentVisits } from "../lib/visits";
import { Cover } from "./ui/Media";

/** Questions d'exemple, dans les noms que connaît le lecteur de chaque langue. */
const EXAMPLES: Record<string, { memory: string; missing: string; issue: string }> = {
  fr: { memory: "Donald cherche des œufs carrés dans les Andes", missing: "Cavazzano jamais publié en France", issue: "Picsou Magazine 300" },
  en: { memory: "Donald looks for square eggs in the Andes", missing: "Romano Scarpa stories never published in the US", issue: "Uncle Scrooge 285" },
  de: { memory: "Donald sucht viereckige Eier in den Anden", missing: "Romano Scarpa nie in Deutschland erschienen", issue: "Lustiges Taschenbuch 100" },
  it: { memory: "Paperino cerca uova quadrate nelle Ande", missing: "storie di Carl Barks mai pubblicate in Italia", issue: "Topolino 3000" },
  es: { memory: "Donald busca huevos cuadrados en los Andes", missing: "Cavazzano nunca publicado en España", issue: "Don Miki 300" },
  pt: { memory: "Donald procura ovos quadrados nos Andes", missing: "Cavazzano nunca publicado no Brasil", issue: "Tio Patinhas 300" },
  nl: { memory: "Donald zoekt vierkante eieren in de Andes", missing: "Cavazzano nooit gepubliceerd in Nederland", issue: "Donald Duck 1952-01" },
};

export function useExamples() {
  const { i18n } = useTranslation();
  return EXAMPLES[(i18n.resolvedLanguage || "en").split("-")[0]] ?? EXAMPLES.en;
}

interface Option {
  key: string;
  href: string;
  label: string;
  sub: string;
  img?: string | null;
  icon?: typeof Bird;
}

const HREF: Record<Suggestion["kind"], (s: Suggestion) => string> = {
  character: (s) => routes.character(s.code),
  creator: (s) => routes.creator(s.code),
  publication: (s) => routes.publication(s.code),
  issue: (s) => routes.issue(s.code, s.publicationcode),
  story: (s) => routes.story(s.code),
  series: (s) => routes.subseries(s.code),
};
const ICON: Partial<Record<Suggestion["kind"], typeof Bird>> = { character: Bird, creator: PenLine, publication: Library };

function useDebounced(value: string, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

export function AskBox({ value = "", autoFocus = false, size = "md" }: { value?: string; autoFocus?: boolean; size?: "sm" | "md" | "lg" }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const id = useId();
  const [q, setQ] = useState(value);
  const [open, setOpen] = useState(false);
  /** -1 : rien de choisi, Entrée pose la question. */
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setQ(value);
    setOpen(false);
  }, [value]);

  const typed = useDebounced(q.trim(), 150);
  const found = useQuery({
    queryKey: ["suggest", typed, i18n.resolvedLanguage],
    queryFn: () => suggest(typed),
    enabled: open && typed.length >= 2,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
  const kindOf = (s: Suggestion) => (s.kind === "story" && s.what && s.what !== "n" ? kindLabel(s.what) : t(`suggest.${s.kind}`));
  const options: Option[] = !open
    ? []
    : q.trim().length < 2
      ? q.trim()
        ? []
        : recentVisits()
            .slice(0, 5)
            .map((v) => ({ key: v.href, href: v.href, label: v.label, sub: t("suggest.recent"), icon: Clock }))
      : (found.data ?? []).map((s) => ({
          key: `${s.kind} ${s.code}`,
          href: HREF[s.kind](s),
          label: s.label,
          sub: [
            kindOf(s),
            s.stories ? t("counts.stories", { count: s.stories, n: formatNumber(s.stories) }) : "",
            s.issues ? t("counts.issues", { count: s.issues, n: formatNumber(s.issues) }) : "",
            s.kind === "publication" || s.kind === "issue" ? countryName(s.code.split("/")[0]) : "",
            year(s.date),
          ]
            .filter(Boolean)
            .join(" · "),
          img: s.img,
          icon: ICON[s.kind],
        }));
  useEffect(() => setActive(-1), [typed]);

  const leave = (to: string) => {
    setOpen(false);
    input.current?.blur();
    navigate(to);
  };
  const submit = () => {
    const text = q.trim();
    if (active >= 0 && options[active]) leave(options[active].href);
    else if (text) leave(routes.ask(text));
    else input.current?.focus();
  };

  return (
    <form
      className={`askbox askbox--${size}${options.length ? " is-open" : ""}`}
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
    >
      <Search size={size === "lg" ? 24 : size === "sm" ? 17 : 20} aria-hidden className="askbox__icon" />
      <input
        ref={input}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && options.length) {
            e.preventDefault();
            setOpen(false);
          } else if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && options.length) {
            e.preventDefault();
            const step = e.key === "ArrowDown" ? 1 : -1;
            // Une place de plus que d'options : la saisie elle-même.
            setActive((a) => ((a + 1 + step + options.length + 1) % (options.length + 1)) - 1);
          }
        }}
        placeholder={t(size === "sm" ? "ask.submit" : "ask.placeholder")}
        aria-label={t("ask.placeholder")}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={options.length > 0}
        aria-controls={`${id}-list`}
        aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
        enterKeyHint="search"
        maxLength={400}
        autoComplete="off"
        // Sur la page de résultats, le clavier du téléphone ne s'ouvre pas tout seul.
        autoFocus={autoFocus}
      />
      {q && size !== "sm" && (
        <button
          type="button"
          className="askbox__clear"
          aria-label={t("common.clear")}
          onClick={() => {
            setQ("");
            input.current?.focus();
          }}
        >
          <X size={18} />
        </button>
      )}
      {size !== "sm" && (
        <button type="submit" className="askbox__go" aria-label={t("ask.submit")}>
          <span>{t("ask.submit")}</span>
          <ArrowRight size={20} aria-hidden />
        </button>
      )}
      <ul className="askbox__list" id={`${id}-list`} role="listbox" aria-label={t("suggest.label")} hidden={!options.length}>
        {options.map((o, i) => (
          <li
            key={o.key}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === active}
            className={i === active ? "is-active" : undefined}
            // La main reste au champ : sans cela, il se fermerait avant le clic.
            onPointerDown={(e) => e.preventDefault()}
            onMouseMove={() => active !== i && setActive(i)}
            onClick={() => leave(o.href)}
          >
            <span className="askbox__media">{o.icon ? <o.icon size={18} aria-hidden /> : <Cover img={o.img} alt="" seed={o.key} />}</span>
            <span className="askbox__text">
              <strong>{o.label}</strong>
              <small>{o.sub}</small>
            </span>
          </li>
        ))}
      </ul>
    </form>
  );
}
