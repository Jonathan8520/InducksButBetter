/** Les histoires d'un auteur, d'un personnage ou d'une saga : type, ordre et pages. */
import type { ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { ListPage } from "../data/people";
import { isKindFilter, type KindCounts, type KindFilter } from "../lib/kinds";
import { KindResults, KindSelect, kindTitle, useKindFallback } from "./kinds";
import { Section } from "./page";
import { Pager, Select } from "./ui/Controls";
import { ErrorState } from "./ui/States";

export type ListOrder = "pubs" | "date_asc" | "date_desc";
const ORDERS: ListOrder[] = ["pubs", "date_asc", "date_desc"];

const PAGE = 30;

export function StoriesSection({
  scope,
  load,
  loadCounts,
  order: first = "pubs",
  tools,
}: {
  /** Ce qui distingue cette liste d'une autre : la fiche, et le rôle choisi. */
  scope: string[];
  load: (opts: { order: ListOrder; offset: number; limit: number; kind: KindFilter }) => Promise<ListPage>;
  loadCounts: () => Promise<KindCounts>;
  order?: ListOrder;
  tools?: ReactNode;
}) {
  const { t } = useTranslation();
  const key = scope.join(" ");
  // Type, ordre et page sont dans l'adresse : au retour d'une fiche, on retrouve la liste où on l'a laissée.
  const [params, setParams] = useSearchParams();
  const asked = params.get("kind");
  const kind: KindFilter = isKindFilter(asked) ? asked : "stories";
  const order = ORDERS.find((o) => o === params.get("sort")) ?? first;
  const offset = Math.max(0, (Number(params.get("page")) || 1) - 1) * PAGE;
  const set = (name: string, value: string | null, replace = true) => {
    const next = new URLSearchParams(params);
    if (value === null) next.delete(name);
    else next.set(name, value);
    if (name !== "page") next.delete("page");
    setParams(next, { replace });
  };
  const setKind = (v: KindFilter) => set("kind", v === "stories" ? null : v);
  const page = useQuery({
    queryKey: ["stories-of", ...scope, order, offset, kind],
    queryFn: () => load({ order, offset, limit: PAGE, kind }),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
  const counts = useQuery({ queryKey: ["kinds-of", ...scope], queryFn: loadCounts, placeholderData: keepPreviousData, staleTime: Infinity });
  useKindFallback(kind, setKind, counts.isPlaceholderData ? undefined : counts.data, key);
  const total = page.data?.total ?? 0;
  return (
    <Section
      id="stories"
      title={page.data ? kindTitle(t, kind, total, "counts.stories") : t("kindGroups.stories")}
      aside={
        <div className="section__tools">
          <KindSelect value={kind} onChange={setKind} counts={counts.data} />
          {tools}
          <Select aria-label={t("search.sort")} value={order} onChange={(e) => set("sort", e.target.value === first ? null : e.target.value)}>
            {ORDERS.map((o) => (
              <option key={o} value={o}>
                {t(`search.sorts.${o}`)}
              </option>
            ))}
          </Select>
        </div>
      }
    >
      {page.isError && <ErrorState error={page.error} retry={() => page.refetch()} />}
      <div className={page.isPlaceholderData ? "is-stale" : undefined}>
        <KindResults kind={kind} sids={page.data?.sids} />
      </div>
      <Pager
        offset={offset}
        limit={PAGE}
        total={total}
        onChange={(o) => {
          set("page", o ? String(o / PAGE + 1) : null, false);
          document.getElementById("stories")?.scrollIntoView({ behavior: "smooth" });
        }}
      />
    </Section>
  );
}
