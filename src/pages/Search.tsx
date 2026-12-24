import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AnimatePresence } from "motion/react";
import { SlidersHorizontal, Search as SearchIcon, X } from "lucide-react";
import { Page, PageHead } from "../components/page";
import { StoryList, StoryRowSkeleton } from "../components/stories";
import { Autocomplete } from "../components/Autocomplete";
import { Button } from "../components/ui/Button";
import { Chip, Field, Input, Pager, Segmented, Select } from "../components/ui/Controls";
import { Sheet } from "../components/ui/Overlay";
import { Empty, ErrorState } from "../components/ui/States";
import { hasCriteria, searchStories, STORY_KINDS, type SearchFilters, type SortKey } from "../data/search";
import { suggestCharacters, suggestPeople } from "../data/omni";
import { countries } from "../data/publications";
import { characterNames, personNames } from "../data/names";
import { formatNumber } from "../lib/format";
import { worksCount } from "../components/kinds";
import { countryName, countryNames, kindLabel } from "../lib/inducks";

const LIMIT = 30;
const SORTS: SortKey[] = ["pubs", "date_desc", "date_asc", "pages"];

type Params = URLSearchParams;

function readFilters(p: Params): SearchFilters {
  const list = (k: string) => (p.get(k) ?? "").split(",").filter(Boolean);
  const num = (k: string) => (p.get(k) ? Number(p.get(k)) : undefined);
  return {
    q: p.get("q") ?? "",
    // Sans précision, des histoires ; « all » pour tout ce que la base contient.
    kinds: p.get("kind") === "all" ? [] : p.get("kind") ? list("kind") : STORY_KINDS,
    from: p.get("from") ?? undefined,
    to: p.get("to") ?? undefined,
    characters: list("char"),
    creators: list("by").map((x) => {
      const [code, role] = x.split(":");
      return { code, role: (role as "write" | "draw") || "any" };
    }),
    publishedIn: p.get("in") ?? undefined,
    notPublishedIn: p.get("notin") ?? undefined,
    pagesMin: num("pmin"),
    pagesMax: num("pmax"),
    // Un ordre inconnu (« pertinence », retirée) : celui d'office.
    sort: SORTS.find((x) => x === p.get("sort")),
  };
}

const usualKinds = (f: SearchFilters) => f.kinds?.join(",") === STORY_KINDS.join(",");
/** Y a-t-il un critère posé par le visiteur ? Le type « histoires », proposé d'office, n'en est pas un. */
const isActive = (f: SearchFilters) => !f.kinds?.length || hasCriteria({ ...f, kinds: usualKinds(f) ? [] : f.kinds });

function useNames(f: SearchFilters) {
  const chars = f.characters ?? [];
  const people = (f.creators ?? []).map((c) => c.code);
  return useQuery({
    queryKey: ["filter-names", chars, people],
    queryFn: async () => {
      const [c, p] = await Promise.all([characterNames(chars), personNames(people)]);
      return { c, p };
    },
    staleTime: Infinity,
    enabled: chars.length + people.length > 0,
  });
}

function Filters({ params, set }: { params: Params; set: (patch: Record<string, string | null>) => void }) {
  const { t } = useTranslation();
  const all = useQuery({ queryKey: ["countries"], queryFn: countries, staleTime: Infinity });
  const kind = params.get("kind") ?? "";
  const chars = (params.get("char") ?? "").split(",").filter(Boolean);
  const by = (params.get("by") ?? "").split(",").filter(Boolean);
  const [role, setRole] = useState<"any" | "write" | "draw">("any");
  const names = useNames({ characters: chars, creators: by.map((x) => ({ code: x.split(":")[0] })) });
  const picked = (list: string[], key: "char" | "by", label: (x: string) => string) =>
    list.length > 0 && (
      <div className="chips">
        {list.map((x) => (
          <Chip key={x} onRemove={() => set({ [key]: list.filter((y) => y !== x).join(",") || null })} removeLabel={t("search.removeFilter", { f: label(x) })}>
            {label(x)}
          </Chip>
        ))}
      </div>
    );

  const countryOptions = useMemo(
    () =>
      (all.data ?? [])
        .map((c) => ({ code: c.code, name: countryName(c.code, c.name) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [all.data],
  );

  return (
    <div className="filters">
      <Field label={t("search.kind")}>
        <Select value={kind} onChange={(e) => set({ kind: e.target.value || null })}>
          <option value="">{t("search.kindStories")}</option>
          {/* Un choix venu d'une question (« couvertures et illustrations ») : il se garde. */}
          {kind.includes(",") && <option value={kind}>{kind.split(",").map(kindLabel).join(", ")}</option>}
          {["n", "k", "c", "i", "a", "t", "g"].map((k) => (
            <option key={k} value={k}>
              {kindLabel(k)}
            </option>
          ))}
          <option value="all">{t("kindGroups.all")}</option>
        </Select>
      </Field>

      <fieldset className="filters__group">
        <legend>{t("search.characters")}</legend>
        <Autocomplete
          label={t("search.addCharacter")}
          placeholder={t("search.addCharacter")}
          queryKey="char"
          load={async (q) =>
            (await suggestCharacters(q)).map((c) => ({
              value: c.code,
              label: c.name,
              sub: t("counts.stories", { count: c.stories, n: formatNumber(c.stories) }),
            }))
          }
          onPick={(s) => !chars.includes(s.value) && set({ char: [...chars, s.value].join(",") })}
        />
        {picked(chars, "char", (x) => names.data?.c.get(x) ?? x)}
      </fieldset>

      <fieldset className="filters__group">
        <legend>{t("search.creators")}</legend>
        <Segmented
          label={t("search.role")}
          value={role}
          onChange={setRole}
          items={[
            { value: "any", label: t("search.roleAny") },
            { value: "write", label: t("search.roleWrite") },
            { value: "draw", label: t("search.roleDraw") },
          ]}
        />
        <Autocomplete
          label={t("search.addCreator")}
          placeholder={t("search.addCreator")}
          queryKey="person"
          load={async (q) =>
            (await suggestPeople(q)).map((p) => ({
              value: p.code,
              label: p.name,
              sub: t("counts.stories", { count: p.stories ?? 0, n: formatNumber(p.stories ?? 0) }),
            }))
          }
          onPick={(s) => {
            const entry = role === "any" ? s.value : `${s.value}:${role}`;
            if (!by.some((b) => b.split(":")[0] === s.value)) set({ by: [...by, entry].join(",") });
          }}
        />
        {picked(by, "by", (x) => {
          const [code, r] = x.split(":");
          return (names.data?.p.get(code) ?? code) + (r ? ` (${t(r === "write" ? "search.roleWrite" : "search.roleDraw").toLowerCase()})` : "");
        })}
      </fieldset>

      <fieldset className="filters__group filters__row">
        <legend>{t("search.period")}</legend>
        <Field label={t("search.from")}>
          <Input
            inputMode="numeric"
            placeholder="1938"
            value={params.get("from") ?? ""}
            onChange={(e) => set({ from: e.target.value.replace(/\D/g, "").slice(0, 4) || null })}
          />
        </Field>
        <Field label={t("search.to")}>
          <Input
            inputMode="numeric"
            placeholder="2026"
            value={params.get("to") ?? ""}
            onChange={(e) => set({ to: e.target.value.replace(/\D/g, "").slice(0, 4) || null })}
          />
        </Field>
      </fieldset>

      <fieldset className="filters__group filters__row">
        <legend>{t("search.pages")}</legend>
        <Field label={t("search.min")}>
          <Input
            inputMode="numeric"
            value={params.get("pmin") ?? ""}
            onChange={(e) => set({ pmin: e.target.value.replace(/\D/g, "").slice(0, 3) || null })}
          />
        </Field>
        <Field label={t("search.max")}>
          <Input
            inputMode="numeric"
            value={params.get("pmax") ?? ""}
            onChange={(e) => set({ pmax: e.target.value.replace(/\D/g, "").slice(0, 3) || null })}
          />
        </Field>
      </fieldset>

      <fieldset className="filters__group">
        <legend>{t("search.publication")}</legend>
        <Field label={t("search.publishedIn")}>
          <Select value={params.get("in") ?? ""} onChange={(e) => set({ in: e.target.value || null })}>
            <option value="">{t("search.anyCountry")}</option>
            {params.get("in")?.includes(",") && <option value={params.get("in")!}>{countryNames(params.get("in")!)}</option>}
            {countryOptions.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("search.notPublishedIn")} hint={t("search.notPublishedInHint")}>
          <Select value={params.get("notin") ?? ""} onChange={(e) => set({ notin: e.target.value || null })}>
            <option value="">{t("search.noCountry")}</option>
            {params.get("notin")?.includes(",") && <option value={params.get("notin")!}>{countryNames(params.get("notin")!)}</option>}
            {countryOptions.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
      </fieldset>
    </div>
  );
}

function ActiveChips({ params, set, f }: { params: Params; set: (patch: Record<string, string | null>) => void; f: SearchFilters }) {
  const { t } = useTranslation();
  const names = useNames(f);
  const chips: { key: string; label: string; remove: () => void }[] = [];
  if (!usualKinds(f))
    chips.push({ key: "kind", label: f.kinds?.length ? f.kinds.map(kindLabel).join(", ") : t("search.kindAll"), remove: () => set({ kind: null }) });
  (f.characters ?? []).forEach((c) =>
    chips.push({
      key: `c${c}`,
      label: names.data?.c.get(c) ?? c,
      remove: () => set({ char: (f.characters ?? []).filter((x) => x !== c).join(",") || null }),
    }),
  );
  (f.creators ?? []).forEach((p) =>
    chips.push({
      key: `p${p.code}`,
      label:
        (names.data?.p.get(p.code) ?? p.code) +
        (p.role && p.role !== "any" ? ` (${t(p.role === "write" ? "search.roleWrite" : "search.roleDraw").toLowerCase()})` : ""),
      remove: () =>
        set({
          by:
            (params.get("by") ?? "")
              .split(",")
              .filter((x) => x && x.split(":")[0] !== p.code)
              .join(",") || null,
        }),
    }),
  );
  if (f.from || f.to)
    chips.push({
      key: "period",
      label: f.from && f.from === f.to ? f.from : `${f.from ?? "…"}–${f.to ?? "…"}`,
      remove: () => set({ from: null, to: null }),
    });
  if (f.pagesMin || f.pagesMax)
    chips.push({
      key: "pages",
      label: t("search.pagesChip", { min: f.pagesMin ?? "0", max: f.pagesMax ?? "∞" }),
      remove: () => set({ pmin: null, pmax: null }),
    });
  if (f.publishedIn)
    chips.push({ key: "in", label: t("search.inChip", { c: countryNames(f.publishedIn) }), remove: () => set({ in: null }) });
  if (f.notPublishedIn)
    chips.push({ key: "notin", label: t("search.notinChip", { c: countryNames(f.notPublishedIn) }), remove: () => set({ notin: null }) });

  if (!chips.length) return null;
  return (
    <div className="chips">
      <AnimatePresence initial={false}>
        {chips.map((c) => (
          <Chip key={c.key} onRemove={c.remove} removeLabel={t("search.removeFilter", { f: c.label })}>
            {c.label}
          </Chip>
        ))}
      </AnimatePresence>
      {chips.length > 1 && (
        <button
          className="chips__clear"
          onClick={() => set({ kind: null, char: null, by: null, from: null, to: null, pmin: null, pmax: null, in: null, notin: null })}
        >
          {t("search.clearFilters")}
        </button>
      )}
    </div>
  );
}

export default function Search() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const f = useMemo(() => readFilters(params), [params]);
  const offset = Number(params.get("page") ?? 1) * LIMIT - LIMIT;
  const [draft, setDraft] = useState(f.q ?? "");
  const [sheet, setSheet] = useState(false);
  useEffect(() => setDraft(f.q ?? ""), [f.q]);

  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === "") next.delete(k);
      else next.set(k, v);
    }
    if (!("page" in patch)) next.delete("page");
    // Retour arrière : la page précédente de la liste, pas celle d'avant la recherche.
    setParams(next, { replace: !("q" in patch || "page" in patch) });
  };

  const active = isActive(f);
  const result = useQuery({
    queryKey: ["search", f, offset],
    queryFn: async () => {
      const page = await searchStories(f, offset, LIMIT);
      if (page.total || !f.q) return { ...page, inSummaries: false };
      // Rien dans les titres : les résumés en parlent peut-être.
      return { ...(await searchStories({ ...f, inDescriptions: true }, offset, LIMIT)), inSummaries: true };
    },
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    set({ q: draft.trim() || null });
  };

  const filterCount =
    (usualKinds(f) ? 0 : 1) +
    (f.characters?.length ?? 0) +
    (f.creators?.length ?? 0) +
    (f.from || f.to ? 1 : 0) +
    (f.pagesMin || f.pagesMax ? 1 : 0) +
    (f.publishedIn ? 1 : 0) +
    (f.notPublishedIn ? 1 : 0);

  const total = result.data?.total ?? 0;

  return (
    <Page title={f.q ? t("search.titleFor", { q: f.q }) : t("search.title")} wide>
      <PageHead title={t("search.title")}>
        <form className="search-box" onSubmit={submit} role="search">
          <SearchIcon size={20} aria-hidden />
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t("search.placeholder")}
            aria-label={t("search.placeholder")}
            enterKeyHint="search"
          />
          {draft && (
            <button type="button" className="search-box__clear" aria-label={t("common.clear")} onClick={() => { setDraft(""); set({ q: null }); }}>
              <X size={16} />
            </button>
          )}
          <Button type="submit" variant="primary">
            {t("search.submit")}
          </Button>
        </form>
      </PageHead>

      <div className="search-layout">
        <aside className="search-layout__filters" aria-label={t("search.filters")}>
          <h2 className="filters__title">{t("search.filters")}</h2>
          <Filters params={params} set={set} />
        </aside>

        <div className="search-layout__results">
          <div className="results-bar">
            <p className="results-bar__count" aria-live="polite">
              {result.data
                ? result.data.capped
                  ? t("search.countCapped", { count: total, n: formatNumber(total) })
                  : worksCount(t, f.kinds, total)
                : " "}
            </p>
            <div className="results-bar__tools">
              <Button
                className="filters-open"
                icon={<SlidersHorizontal size={16} />}
                onClick={() => setSheet(true)}
              >
                {t("search.filters")}
                {filterCount > 0 && <span className="badge-count">{filterCount}</span>}
              </Button>
              <Select
                aria-label={t("search.sort")}
                value={f.sort ?? "pubs"}
                onChange={(e) => set({ sort: e.target.value })}
              >
                {SORTS.map((x) => (
                  <option key={x} value={x}>
                    {t(`search.sorts.${x}`)}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <ActiveChips params={params} set={set} f={f} />

          {result.data?.inSummaries && total > 0 && <p className="results-hint muted">{t("search.fromSummaries")}</p>}
          {!active && result.data && <p className="results-hint muted">{t("search.browseHint")}</p>}

          {result.isError ? (
            <ErrorState error={result.error} retry={() => result.refetch()} />
          ) : !result.data ? (
            <StoryRowSkeleton n={8} />
          ) : result.data.sids.length === 0 ? (
            <Empty title={t("search.noResults")}>{t("search.noResultsHint")}</Empty>
          ) : (
            <div className={result.isPlaceholderData ? "is-stale" : undefined}>
              <StoryList sids={result.data.sids} />
              <Pager
                offset={offset}
                limit={LIMIT}
                total={total}
                capped={result.data.capped}
                onChange={(o) => {
                  set({ page: String(o / LIMIT + 1) });
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
              />
            </div>
          )}
        </div>
      </div>

      <Sheet
        open={sheet}
        onClose={() => setSheet(false)}
        title={t("search.filters")}
        footer={
          <Button variant="primary" onClick={() => setSheet(false)} className="btn--block">
            {t("search.showResults")}
          </Button>
        }
      >
        <Filters params={params} set={set} />
      </Sheet>
    </Page>
  );
}
