import { useQuery } from "@tanstack/react-query";
import { open } from "@tauri-apps/plugin-dialog";
import { Compass, FolderInput, Play } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ImportDialog } from "../components/ImportDialog";
import { CardSkeleton, CoverImage, MangaCard } from "../components/MangaCard";
import { Button, ProgressBar, Shelf } from "../components/ui";
import { api } from "../lib/api";
import { relativeTime } from "../lib/format";
import { anilistImage, coverUrl } from "../lib/images";
import type { AniCard, ContinueItem, UpdateEntry } from "../lib/types";
import { useSettings } from "../stores/settings";

export default function Home() {
  const navigate = useNavigate();
  const showCharts = useSettings((s) => s.settings.homeShowCharts);
  const { data: overview } = useQuery({ queryKey: ["overview"], queryFn: api.overview });
  const { data: cont, isLoading: contLoading } = useQuery({ queryKey: ["continue"], queryFn: () => api.continueReading(14) });
  const { data: updates } = useQuery({ queryKey: ["updates"], queryFn: () => api.getUpdates(300) });
  const { data: sources } = useQuery({ queryKey: ["sources"], queryFn: api.listSources });
  const mdEnabled = sources?.some((s) => s.id === "mangadex" && s.enabled);
  const alEnabled = sources?.some((s) => s.id === "anilist" && s.enabled);
  const [importPaths, setImportPaths] = useState<string[] | null>(null);

  const fresh = (updates ?? []).filter((u) => !u.read).slice(0, 8);
  const firstRun = !contLoading && (cont?.length ?? 0) === 0 && (overview?.library ?? 0) === 0;

  const pickFiles = async () => {
    const picked = await open({
      multiple: true,
      title: "Choose comic archives",
      filters: [{ name: "Comic archives", extensions: ["cbz", "cbr", "zip", "rar"] }],
    });
    if (picked && picked.length) setImportPaths(picked);
  };

  return (
    <div className="pb-12">
      <header className="px-8 pt-7 pb-2">
        <h1 className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">Home</h1>
        {overview && overview.library > 0 && (
          <p className="mt-1 text-[13.5px] text-muted">
            {overview.unread > 0
              ? `${overview.unread} unread chapter${overview.unread === 1 ? "" : "s"} across ${overview.library} series in your library.`
              : `You're caught up on all ${overview.library} series in your library.`}
          </p>
        )}
      </header>

      {firstRun && (
        <section className="animate-rise mx-8 mt-4 grid gap-6 overflow-hidden rounded-2xl border border-line bg-raised p-7 md:grid-cols-[1fr_auto]">
          <div>
            <h2 className="text-[22px] font-extrabold tracking-[-0.02em]">Start a shelf</h2>
            <p className="mt-2 max-w-lg text-[14px] text-muted">
              Find series on MangaDex and add them to your library, or bring in CBZ and CBR files you already own. Reading progress is saved to the page.
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <Button variant="primary" icon={<Compass className="size-4" />} onClick={() => navigate("/browse/mangadex")}>
                Browse MangaDex
              </Button>
              <Button icon={<FolderInput className="size-4" />} onClick={pickFiles}>
                Import files
              </Button>
            </div>
          </div>
          <p className="hidden self-center text-[64px] leading-none font-bold text-accent/80 md:block" style={{ writingMode: "vertical-rl", fontFamily: '"Yu Mincho", serif' }} aria-hidden>
            読書
          </p>
        </section>
      )}

      {(contLoading || (cont && cont.length > 0)) && (
        <Shelf title="Continue reading">
          {contLoading
            ? Array.from({ length: 3 }, (_, i) => <div key={i} className="skeleton h-[132px] w-[340px] shrink-0 rounded-xl" />)
            : cont!.map((c) => <ContinueCard key={c.mangaId} item={c} />)}
        </Shelf>
      )}

      {fresh.length > 0 && (
        <section className="mt-9 px-8">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="text-[19px] font-bold tracking-[-0.01em]">New chapters</h2>
            <Link to="/history?tab=updates" className="text-[13px] font-semibold text-accent hover:underline">
              See all updates
            </Link>
          </div>
          <div className="grid gap-x-6 gap-y-1 lg:grid-cols-2">
            {fresh.map((u) => (
              <UpdateRow key={u.chapterId} u={u} />
            ))}
          </div>
        </section>
      )}

      {showCharts && alEnabled && <TrendingChart />}
      {mdEnabled && (
        <>
          <SourceShelf title="Popular on MangaDex" listing="popular" link="/browse/mangadex" />
          <SourceShelf title="Recently updated on MangaDex" listing="latest" link="/browse/mangadex?tab=latest" />
        </>
      )}
      {importPaths && <ImportDialog paths={importPaths} onClose={() => setImportPaths(null)} />}
    </div>
  );
}

function ContinueCard({ item }: { item: ContinueItem }) {
  const navigate = useNavigate();
  const progress = item.pageCount > 0 ? (item.page + 1) / item.pageCount : 0;
  return (
    <div className="group flex h-[132px] w-[340px] shrink-0 overflow-hidden rounded-xl border border-line bg-raised transition-colors hover:border-faint/60">
      <Link to={`/manga/${item.mangaId}`} className="w-[88px] shrink-0" title={`Open ${item.mangaTitle}`}>
        <CoverImage src={coverUrl(item.sourceId, item.coverUrl, 240)} alt={item.mangaTitle} className="size-full" />
      </Link>
      <button
        onClick={() => navigate(`/read/${item.chapterId}`)}
        className="flex min-w-0 flex-1 flex-col px-4 py-3 text-left"
        title={`Read ${item.chapterName}`}
      >
        <span className="line-clamp-2 text-[14px] leading-snug font-bold">{item.mangaTitle}</span>
        <span className="mt-1 truncate text-[12.5px] text-muted">{item.chapterName}</span>
        <span className="mt-auto flex items-center justify-between gap-2 text-[12px] text-faint">
          <span className="tabular">
            {item.upNext ? "Up next" : item.pageCount > 0 ? `Page ${item.page + 1} of ${item.pageCount}` : "Started"}
          </span>
          <span className="flex items-center gap-1 font-semibold text-accent opacity-0 transition-opacity group-hover:opacity-100">
            <Play className="size-3.5 fill-current" /> {item.upNext ? "Start" : "Resume"}
          </span>
        </span>
        <ProgressBar className="mt-2" value={item.upNext ? 0 : progress} />
      </button>
    </div>
  );
}

export function UpdateRow({ u }: { u: UpdateEntry }) {
  const navigate = useNavigate();
  return (
    <button
      onClick={() => navigate(`/read/${u.chapterId}`)}
      className="flex items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-raised"
    >
      <CoverImage src={coverUrl(u.sourceId, u.coverUrl, 120)} alt={u.mangaTitle} className="h-[54px] w-9 shrink-0 rounded" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-semibold">{u.mangaTitle}</span>
        <span className="block truncate text-[12.5px] text-muted">{u.chapterName}</span>
      </span>
      {u.isNew && <span className="size-2 shrink-0 rounded-full bg-accent" title="New" />}
      <span className="shrink-0 text-[12px] text-faint">{relativeTime(u.fetchedAt)}</span>
    </button>
  );
}

function TrendingChart() {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["anilist", "discover", "TRENDING_DESC", 1],
    queryFn: () => api.anilistDiscover({ sort: "TRENDING_DESC", page: 1 }),
    staleTime: 30 * 60_000,
  });
  if (isError) return null;
  return (
    <Shelf
      title="Trending this week"
      action={
        <Link to="/browse/anilist" className="text-[13px] font-semibold text-accent hover:underline">
          Full chart
        </Link>
      }
    >
      {isLoading
        ? Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="w-[150px] shrink-0">
              <CardSkeleton />
            </div>
          ))
        : data!.items.slice(0, 10).map((m, i) => <RankedCard key={m.id} m={m} rank={i + 1} />)}
    </Shelf>
  );
}

function RankedCard({ m, rank }: { m: AniCard; rank: number }) {
  return (
    <Link to={`/anilist/${m.id}`} className="group flex shrink-0 flex-col items-end" title={m.title}>
      {/* The numeral sits beside the cover only, so it never runs into the title. */}
      <span className="flex items-end">
        <span className={`rank-numeral relative z-0 -mr-3 text-[104px] select-none ${rank === 1 ? "top" : ""}`}>{rank}</span>
        <span className="relative z-10 block aspect-[2/3] w-[124px] overflow-hidden rounded-md ring-1 ring-line/70 group-hover:ring-faint/70">
          <CoverImage src={anilistImage(m.cover)} alt={m.title} className="size-full" />
        </span>
      </span>
      <span className="mt-2 line-clamp-2 block w-[124px] text-[12.5px] leading-[1.35] font-semibold">{m.title}</span>
    </Link>
  );
}

function SourceShelf({ title, listing, link }: { title: string; listing: "popular" | "latest"; link: string }) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["browse", "mangadex", listing, "", {}, 1],
    queryFn: () => api.browse("mangadex", listing, 1),
    staleTime: 10 * 60_000,
  });
  if (isError) return null;
  return (
    <Shelf
      title={title}
      action={
        <Link to={link} className="text-[13px] font-semibold text-accent hover:underline">
          Browse
        </Link>
      }
    >
      {isLoading
        ? Array.from({ length: 7 }, (_, i) => (
            <div key={i} className="w-[150px] shrink-0">
              <CardSkeleton />
            </div>
          ))
        : data!.items.slice(0, 16).map((m) => (
            <div key={m.id} className="w-[150px] shrink-0">
              <MangaCard to={`/manga/${m.id}`} title={m.title} cover={coverUrl(m.sourceId, m.coverUrl)} inLibrary={m.inLibrary} />
            </div>
          ))}
    </Shelf>
  );
}
