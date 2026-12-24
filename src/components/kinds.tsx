import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Select } from "./ui/Controls";
import { StoryGallery, StoryList } from "./stories";
import { formatNumber } from "../lib/format";
import { bestKind, isKindFilter, KIND_FILTERS, KIND_GROUPS, VISUAL_KINDS, type KindCounts, type KindFilter, type KindGroup } from "../lib/kinds";

/**
 * Menu des types de contenu : histoires, couvertures, illustrations… avec leur nombre. Les
 * types absents sont masqués (sauf celui choisi et « Tout »).
 */
export function KindSelect({ value, onChange, counts }: { value: KindFilter; onChange: (v: KindFilter) => void; counts?: KindCounts }) {
  const { t } = useTranslation();
  const shown = KIND_FILTERS.filter((k) => !counts || k === "all" || k === value || counts[k] > 0);
  return (
    <Select
      aria-label={t("common.contentKind")}
      value={value}
      onChange={(e) => {
        if (isKindFilter(e.target.value)) onChange(e.target.value);
      }}
    >
      {shown.map((k) => (
        <option key={k} value={k}>
          {t(`kindGroups.${k}`)}
          {counts ? ` (${formatNumber(counts[k])})` : ""}
        </option>
      ))}
    </Select>
  );
}

/**
 * « Histoires » est le réglage par défaut ; pour un dessinateur de couvertures ou une série
 * d'articles, il donnerait une liste vide. On bascule alors une fois sur le type le plus
 * fourni.
 */
export function useKindFallback(kind: KindFilter, setKind: (v: KindFilter) => void, counts: KindCounts | undefined, key: string) {
  const done = useRef<string | null>(null);
  useEffect(() => {
    if (kind === "stories" && counts && counts.stories === 0 && counts.all > 0 && done.current !== key) {
      done.current = key;
      setKind(bestKind(counts));
    }
  }, [kind, counts, key, setKind]);
}

/** Titre de la section : « 881 histoires », « 1 213 couvertures »… */
export function kindTitle(t: TFunction, kind: KindFilter, total: number, storiesKey: string) {
  const opts = { count: total, n: formatNumber(total) };
  return kind === "stories" ? t(storiesKey, opts) : t(`kindCount.${kind}`, opts);
}

/** « 1 213 couvertures », « 894 histoires » : le mot suit le type demandé (codes Inducks). */
export function worksCount(t: TFunction, kinds: string[] | undefined, total: number) {
  const opts = { count: total, n: formatNumber(total) };
  const group = (Object.keys(KIND_GROUPS) as KindGroup[]).find((g) => kinds?.length && kinds.every((k) => (KIND_GROUPS[g] as readonly string[]).includes(k)));
  return group === "stories" ? t("counts.stories", opts) : t(`kindCount.${group ?? "all"}`, opts);
}

/** Liste pour les histoires et les textes, galerie pour les images (rien tant que la page charge). */
export function KindResults({ kind, sids }: { kind: KindFilter; sids: number[] | undefined }) {
  const { t } = useTranslation();
  if (!sids) return null;
  const empty = <p className="muted">{t("kindGroups.none")}</p>;
  return VISUAL_KINDS.has(kind) ? <StoryGallery sids={sids} empty={empty} /> : <StoryList sids={sids} empty={empty} />;
}
