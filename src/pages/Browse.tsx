import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { Blocks, ChevronRight, FolderOpen, Globe, TrendingUp } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { CardSkeleton, MangaCard } from "../components/MangaCard";
import { Button, EmptyState, SearchInput } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { anilistImage, coverUrl } from "../lib/images";
import type { SourceView } from "../lib/types";

export default function Browse() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  const { data: sources = [], isLoading } = useQuery({ queryKey: ["sources"], queryFn: api.listSources });
  const installed = sources.filter((s) => s.enabled);
  const searchable = installed.filter((s) => s.kind !== "metadata" && s.supportsSearch);
  const anilist = installed.find((s) => s.id === "anilist");

  const submit = (v: string) => {
    const t = v.trim();
    setParams(t ? { q: t } : {});
  };

  return (
    <div className="pb-12">
      <div className="px-8 pt-7">
        <h1 className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">Browse</h1>
        <SearchInput
          value={text}
          onChange={setText}
          onSubmit={submit}
          placeholder="Search every installed source"
          className="mt-4 max-w-xl"
          autoFocus={!q}
        />
      </div>

      {q ? (
        <div className="mt-6">
          {searchable.map((s) => (
            <SearchShelf key={s.id} source={s} query={q} />
          ))}
          {anilist && <AniListShelf query={q} />}
          {searchable.length === 0 && !isLoading && (
            <EmptyState title="No sources to search" actions={<Button onClick={() => navigate("/sources")}>Open Sources</Button>}>
              Install a source first.
            </EmptyState>
          )}
        </div>
      ) : (
        <div className="mt-8 px-8">
          <h2 className="mb-3 text-[13px] font-semibold text-muted">Installed sources</h2>
          <div className="grid gap-3 xl:grid-cols-2">
            {isLoading
              ? Array.from({ length: 3 }, (_, i) => <div key={i} className="skeleton h-[92px] rounded-xl" />)
              : installed.map((s) => <SourceRow key={s.id} s={s} />)}
          </div>
          {sources.some((s) => !s.enabled) && (
            <Link to="/sources" className="mt-4 inline-flex items-center gap-1.5 text-[13px] font-semibold text-accent hover:underline">
              <Blocks className="size-4" /> More sources are available to install
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

export function SourceMark({ id, name, className }: { id: string; name: string; className?: string }) {
  const Icon = id === "local" ? FolderOpen : id === "anilist" ? TrendingUp : Globe;
  return (
    <span className={clsx("flex shrink-0 items-center justify-center rounded-xl bg-accent/12 text-accent", className ?? "size-11")} aria-label={name}>
      <Icon className="size-5" />
    </span>
  );
}

function languageSummary(s: SourceView): string {
  if (s.kind === "local") return "Files on this computer";
  if (s.kind === "metadata") return "Charts and metadata";
  const langs = (s.config.languages as string[] | undefined) ?? s.defaultLanguages;
  if (!langs.length) return "All languages";
  const names = langs.map((c) => s.languages.find((l) => l.code === c)?.name ?? c);
  return names.length > 2 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : names.join(", ");
}

function SourceRow({ s }: { s: SourceView }) {
  const navigate = useNavigate();
  const base = s.id === "anilist" ? "/browse/anilist" : `/browse/${s.id}`;
  return (
    <div className="flex items-center gap-4 rounded-xl border border-line bg-raised p-4">
      <SourceMark id={s.id} name={s.name} />
      <button onClick={() => navigate(base)} className="min-w-0 flex-1 text-left">
        <div className="flex items-center gap-2">
          <span className="text-[15px] font-bold">{s.name}</span>
          {s.health && (
            <span
              title={s.health.message}
              className={clsx("size-2 rounded-full", s.health.status === "ok" ? "bg-emerald-400" : s.health.status === "degraded" ? "bg-amber-400" : "bg-red-400")}
            />
          )}
        </div>
        <div className="truncate text-[12.5px] text-muted">{languageSummary(s)}</div>
      </button>
      {s.kind !== "metadata" ? (
        <div className="flex shrink-0 gap-1.5">
          {s.supportsPopular && (
            <Button size="sm" onClick={() => navigate(`${base}?tab=popular`)}>
              {s.kind === "local" ? "All series" : "Popular"}
            </Button>
          )}
          {s.supportsLatest && (
            <Button size="sm" onClick={() => navigate(`${base}?tab=latest`)}>
              {s.kind === "local" ? "Recent" : "Latest"}
            </Button>
          )}
        </div>
      ) : (
        <Button size="sm" onClick={() => navigate(base)}>
          Charts
        </Button>
      )}
    </div>
  );
}

function SearchShelf({ source, query }: { source: SourceView; query: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["search", source.id, query],
    queryFn: () => api.browse(source.id, "search", 1, query),
    staleTime: 5 * 60_000,
  });
  return (
    <section className="mb-8">
      <div className="mb-3 flex items-center justify-between px-8">
        <h2 className="flex items-center gap-2.5 text-[17px] font-bold">
          {source.name}
          {data && <span className="tabular text-[13px] font-medium text-faint">{data.items.length}{data.hasNext ? "+" : ""} results</span>}
        </h2>
        {data && data.items.length > 0 && (
          <Link to={`/browse/${source.id}?q=${encodeURIComponent(query)}`} className="flex items-center gap-0.5 text-[13px] font-semibold text-accent hover:underline">
            See all <ChevronRight className="size-4" />
          </Link>
        )}
      </div>
      <div className="shelf flex gap-4 overflow-x-auto px-8 pb-1">
        {isLoading &&
          Array.from({ length: 7 }, (_, i) => (
            <div key={i} className="w-[140px] shrink-0">
              <CardSkeleton />
            </div>
          ))}
        {error && <p className="text-[13px] text-red-400">{errorMessage(error)}</p>}
        {data && data.items.length === 0 && <p className="text-[13px] text-muted">No results for "{query}".</p>}
        {data?.items.map((m) => (
          <div key={m.id} className="w-[140px] shrink-0">
            <MangaCard to={`/manga/${m.id}`} title={m.title} cover={coverUrl(m.sourceId, m.coverUrl, 300)} inLibrary={m.inLibrary} />
          </div>
        ))}
      </div>
    </section>
  );
}

function AniListShelf({ query }: { query: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["anilist", "search", query],
    queryFn: () => api.anilistDiscover({ search: query }),
    staleTime: 10 * 60_000,
  });
  return (
    <section className="mb-8">
      <div className="mb-3 px-8">
        <h2 className="text-[17px] font-bold">AniList</h2>
        <p className="text-[12.5px] text-muted">Details, ratings and where to read officially</p>
      </div>
      <div className="shelf flex gap-4 overflow-x-auto px-8 pb-1">
        {isLoading &&
          Array.from({ length: 7 }, (_, i) => (
            <div key={i} className="w-[140px] shrink-0">
              <CardSkeleton />
            </div>
          ))}
        {error && <p className="text-[13px] text-red-400">{errorMessage(error)}</p>}
        {data && data.items.length === 0 && <p className="text-[13px] text-muted">No results for "{query}".</p>}
        {data?.items.map((m) => (
          <div key={m.id} className="w-[140px] shrink-0">
            <MangaCard to={`/anilist/${m.id}`} title={m.title} cover={anilistImage(m.cover)} subtitle={m.score ? `${m.score}% rating` : m.year ?? undefined} />
          </div>
        ))}
      </div>
    </section>
  );
}
