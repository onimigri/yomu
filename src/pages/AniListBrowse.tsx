import { useInfiniteQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { CardSkeleton, MangaCard } from "../components/MangaCard";
import { VirtualGrid } from "../components/VirtualGrid";
import { Chip, EmptyState, ErrorState, PageHeader, SearchInput, Segmented, Select, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { COUNTRY_LABEL } from "../lib/format";
import { anilistImage } from "../lib/images";
import { useSettings } from "../stores/settings";

const SORTS = [
  { value: "TRENDING_DESC", label: "Trending" },
  { value: "POPULARITY_DESC", label: "Popular" },
  { value: "SCORE_DESC", label: "Top rated" },
  { value: "START_DATE_DESC", label: "New" },
];

const GENRES = [
  "Action", "Adventure", "Comedy", "Drama", "Ecchi", "Fantasy", "Horror", "Mahou Shoujo", "Mecha", "Music",
  "Mystery", "Psychological", "Romance", "Sci-Fi", "Slice of Life", "Sports", "Supernatural", "Thriller",
];

export default function AniListBrowse() {
  const [params, setParams] = useSearchParams();
  const cardSize = useSettings((s) => s.settings.cardSize);
  const sort = params.get("sort") ?? "TRENDING_DESC";
  const country = params.get("country") ?? "";
  const status = params.get("status") ?? "";
  const genre = params.get("genre") ?? "";
  const search = params.get("q") ?? "";
  const [text, setText] = useState(search);
  useEffect(() => setText(search), [search]);

  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  const query = useInfiniteQuery({
    queryKey: ["anilist", "browse", sort, country, status, genre, search],
    queryFn: ({ pageParam }) =>
      api.anilistDiscover({ sort, page: pageParam, country: country || undefined, status: status || undefined, genre: genre || undefined, search: search || undefined }),
    initialPageParam: 1,
    getNextPageParam: (last, all) => (last.hasNext && all.length < 20 ? all.length + 1 : undefined),
    staleTime: 30 * 60_000,
  });
  const items = useMemo(() => {
    const seen = new Set<number>();
    return (query.data?.pages ?? []).flatMap((p) => p.items).filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
  }, [query.data]);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  const onEnd = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  const ranked = !search && !genre && !status;

  return (
    <div className="pb-12">
      <PageHeader
        title="AniList charts"
        subtitle="Open a title to see where it is published officially and find it on your sources."
        actions={
          <>
            {!search && <Segmented value={sort} options={SORTS} onChange={(v) => set("sort", v)} />}
            <SearchInput value={text} onChange={setText} onSubmit={(v) => set("q", v.trim())} placeholder="Search AniList" className="w-56" />
          </>
        }
      >
        <div className="mt-4 flex flex-wrap items-center gap-1.5">
          {["", "JP", "KR", "CN"].map((c) => (
            <Chip key={c} active={country === c} onClick={() => set("country", c)}>
              {c ? COUNTRY_LABEL[c] : "Everything"}
            </Chip>
          ))}
          <span className="mx-2 h-5 w-px bg-line" />
          {[
            ["", "Any status"],
            ["RELEASING", "Releasing"],
            ["FINISHED", "Finished"],
          ].map(([v, l]) => (
            <Chip key={v} active={status === v} onClick={() => set("status", v)}>
              {l}
            </Chip>
          ))}
          <Select
            label="Genre"
            value={genre}
            onChange={(v) => set("genre", v)}
            className="ml-2 w-44"
            options={[{ value: "", label: "Any genre" }, ...GENRES.map((g) => ({ value: g, label: g }))]}
          />
        </div>
      </PageHeader>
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
          <EmptyState title="No titles match">Try a different genre or status.</EmptyState>
        ) : (
          <VirtualGrid
            items={items}
            getKey={(m) => m.id}
            minItemWidth={cardSize}
            onEndReached={onEnd}
            infoHeight={70}
            renderItem={(m, i) => (
              <MangaCard
                to={`/anilist/${m.id}`}
                title={m.title}
                cover={anilistImage(m.cover)}
                subtitle={[ranked ? `#${i + 1}` : null, m.score ? `${m.score}%` : null, m.country ? COUNTRY_LABEL[m.country] : null].filter(Boolean).join("  ")}
              />
            )}
            footer={<div className="flex h-16 items-center justify-center">{isFetchingNextPage && <Spinner />}</div>}
          />
        )}
      </div>
    </div>
  );
}
