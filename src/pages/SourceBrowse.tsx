import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { SlidersHorizontal } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { countActiveFilters, FilterPanel } from "../components/FilterPanel";
import { CardSkeleton, MangaCard } from "../components/MangaCard";
import { VirtualGrid } from "../components/VirtualGrid";
import { Button, EmptyState, ErrorState, PageHeader, SearchInput, Segmented, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { coverUrl } from "../lib/images";
import type { FilterValues, Listing } from "../lib/types";
import { useSettings } from "../stores/settings";

// Filters survive navigating into a manga and back.
const filterMemory = new Map<string, FilterValues>();

export default function SourceBrowse() {
  const { sourceId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const cardSize = useSettings((s) => s.settings.cardSize);
  const q = params.get("q") ?? "";
  const tab = (params.get("tab") as Listing | null) ?? (q ? "search" : "popular");
  const listing: Listing = q ? "search" : tab === "latest" ? "latest" : "popular";
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  const [filters, setFiltersState] = useState<FilterValues>(() => filterMemory.get(sourceId) ?? {});
  const setFilters = (f: FilterValues) => {
    filterMemory.set(sourceId, f);
    setFiltersState(f);
  };
  const [showFilters, setShowFilters] = useState(false);

  const { data: sources } = useQuery({ queryKey: ["sources"], queryFn: api.listSources });
  const source = sources?.find((s) => s.id === sourceId);
  const { data: filterDefs = [] } = useQuery({
    queryKey: ["filters", sourceId],
    queryFn: () => api.sourceFilters(sourceId),
    staleTime: 30 * 60_000,
  });
  const activeFilters = countActiveFilters(filterDefs, filters);

  const query = useInfiniteQuery({
    queryKey: ["browse", sourceId, listing, q, filters],
    queryFn: ({ pageParam }) => api.browse(sourceId, listing, pageParam, q, filters),
    initialPageParam: 1,
    getNextPageParam: (last, all) => (last.hasNext ? all.length + 1 : undefined),
    staleTime: 5 * 60_000,
  });

  const items = useMemo(() => {
    const seen = new Set<number>();
    return (query.data?.pages ?? []).flatMap((p) => p.items).filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
  }, [query.data]);

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  const onEnd = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const isLocal = source?.kind === "local";
  const tabs: { value: Listing; label: string }[] = [
    ...(source?.supportsPopular !== false ? [{ value: "popular" as Listing, label: isLocal ? "All series" : "Popular" }] : []),
    ...(source?.supportsLatest ? [{ value: "latest" as Listing, label: isLocal ? "Recently changed" : "Latest" }] : []),
  ];

  return (
    <div className="pb-12">
      <PageHeader
        title={source?.name ?? "Source"}
        subtitle={q ? `Results for "${q}"` : undefined}
        actions={
          <>
            {!q && tabs.length > 1 && (
              <Segmented value={listing} options={tabs} onChange={(v) => setParams({ tab: v }, { replace: true })} />
            )}
            <SearchInput
              value={text}
              onChange={setText}
              onSubmit={(v) => setParams(v.trim() ? { q: v.trim() } : { tab }, { replace: true })}
              placeholder={`Search ${source?.name ?? ""}`}
              className="w-64"
            />
            {filterDefs.length > 0 && (
              <Button icon={<SlidersHorizontal className="size-4" />} onClick={() => setShowFilters(true)}>
                Filters
                {activeFilters > 0 && <span className="tabular rounded-full bg-accent px-1.5 text-[11px] leading-[18px] text-accent-ink">{activeFilters}</span>}
              </Button>
            )}
          </>
        }
      />
      <div className="px-8">
        {query.isLoading ? (
          <div className="grid gap-5" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${cardSize}px, 1fr))` }}>
            {Array.from({ length: 18 }, (_, i) => (
              <CardSkeleton key={i} />
            ))}
          </div>
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState title={q ? `Nothing found for "${q}"` : "Nothing here yet"}>
            {isLocal
              ? "Put CBZ, CBR or folders of images into your local library folder, or drop files onto this window."
              : activeFilters
                ? "Try removing some filters."
                : "Try another search."}
          </EmptyState>
        ) : (
          <VirtualGrid
            items={items}
            getKey={(m) => m.id}
            minItemWidth={cardSize}
            onEndReached={onEnd}
            renderItem={(m) => (
              <MangaCard to={`/manga/${m.id}`} title={m.title} cover={coverUrl(m.sourceId, m.coverUrl, 360)} inLibrary={m.inLibrary} />
            )}
            footer={
              <div className="flex h-16 items-center justify-center text-[13px] text-faint">
                {isFetchingNextPage ? <Spinner /> : !hasNextPage && items.length > 30 ? "End of results" : null}
              </div>
            }
          />
        )}
      </div>
      {showFilters && <FilterPanel defs={filterDefs} values={filters} onApply={setFilters} onClose={() => setShowFilters(false)} />}
    </div>
  );
}
