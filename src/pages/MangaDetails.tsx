import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import clsx from "clsx";
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowUpDown,
  Bookmark,
  BookmarkCheck,
  BookmarkPlus,
  Check,
  CheckCheck,
  CircleCheck,
  Clock,
  ExternalLink as ExternalIcon,
  Eye,
  EyeOff,
  Globe,
  ListChecks,
  MoreHorizontal,
  Play,
  RefreshCw,
  Repeat2,
  Star,
  Tags,
  Trash2,
  X,
} from "lucide-react";
import { memo, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { SetCategoriesDialog } from "../components/CategoryDialogs";
import { ExternalLinks, openExternal } from "../components/ExternalLinks";
import { CoverImage } from "../components/MangaCard";
import { MigrateDialog } from "../components/MigrateDialog";
import { Button, Chip, EmptyState, ErrorState, IconButton, Menu, Segmented, Skeleton, Spinner } from "../components/ui";
import { useScrollElement, useScrollMargin } from "../hooks/useScroll";
import { api, errorMessage } from "../lib/api";
import { relativeTime, shortDate, STATUS_LABEL } from "../lib/format";
import { anilistImage, coverUrl } from "../lib/images";
import type { Chapter, Manga } from "../lib/types";
import { toast } from "../stores/ui";

type ChapterFilter = "all" | "unread" | "downloaded" | "bookmarked";

/** Next chapter to open: the oldest unread one, or the first chapter. */
export function resumeTarget(chapters: Chapter[]): { chapter: Chapter; label: string } | null {
  const readable = [...chapters].reverse().filter((c) => !(c.externalUrl && !c.pageCount));
  if (!readable.length) return null;
  // Several groups may release the same chapter: a number read in any release counts as read.
  const readNumbers = new Set(readable.filter((c) => c.read && c.number != null).map((c) => c.number));
  const next = readable.find((c) => !c.read && (c.number == null || !readNumbers.has(c.number)));
  const short = (c: Chapter) => (c.number != null ? `Ch. ${c.number}` : c.name);
  if (!next) return { chapter: readable[0], label: "Read again" };
  if (next.lastPage > 0) return { chapter: next, label: `Continue ${short(next)}` };
  if (readable.some((c) => c.read)) return { chapter: next, label: `Read ${short(next)}` };
  return { chapter: next, label: "Start reading" };
}

export default function MangaDetails() {
  const id = Number(useParams().id);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const mangaQ = useQuery({ queryKey: ["manga", id], queryFn: () => api.getManga(id) });
  const chaptersQ = useQuery({ queryKey: ["chapters", id], queryFn: () => api.getChapters(id) });
  const { data: sources } = useQuery({ queryKey: ["sources"], queryFn: api.listSources });
  const m = mangaQ.data;
  const source = sources?.find((s) => s.id === m?.sourceId);
  const anilistQ = useQuery({
    queryKey: ["anilist-for", id],
    queryFn: () => api.anilistForManga(id),
    enabled: !!m && !!sources?.find((s) => s.id === "anilist")?.enabled,
    staleTime: 3600_000,
    retry: false,
  });
  const al = anilistQ.data;
  const [refreshing, setRefreshing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [catDialog, setCatDialog] = useState(false);
  const [migrate, setMigrate] = useState(false);

  const chapters = chaptersQ.data ?? [];
  const resume = useMemo(() => resumeTarget(chapters), [chapters]);
  const canDownload = !!source?.allowsDownloads;

  const refresh = async () => {
    setRefreshing(true);
    try {
      const [mm, cc] = await Promise.all([api.getManga(id, true), api.getChapters(id, true)]);
      qc.setQueryData(["manga", id], mm);
      qc.setQueryData(["chapters", id], cc);
      qc.invalidateQueries({ queryKey: ["library"] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setRefreshing(false);
    }
  };

  const toggleLibrary = async () => {
    if (!m) return;
    const next = !m.inLibrary;
    await api.setInLibrary(id, next);
    qc.setQueryData(["manga", id], { ...m, inLibrary: next });
    qc.invalidateQueries({ queryKey: ["library"] });
    qc.invalidateQueries({ queryKey: ["overview"] });
    if (next) toast.success(`Added ${m.title} to your library`, { label: "Categories", run: () => setCatDialog(true) });
    else toast.info(`Removed ${m.title} from your library`, { label: "Undo", run: () => api.setInLibrary(id, true).then(() => mangaQ.refetch()) });
  };

  const download = async (which: "next" | "next5" | "unread" | "all") => {
    const order = [...chapters].reverse().filter((c) => !c.downloadStatus && !(c.externalUrl && !c.pageCount));
    const unread = order.filter((c) => !c.read);
    const pick = which === "next" ? unread.slice(0, 1) : which === "next5" ? unread.slice(0, 5) : which === "unread" ? unread : order;
    if (!pick.length) return toast.info("Those chapters are already downloaded or queued");
    try {
      const n = await api.enqueueDownloads(pick.map((c) => c.id));
      toast.success(`Queued ${n} chapter${n === 1 ? "" : "s"} for download`, { label: "View", run: () => navigate("/downloads") });
      chaptersQ.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const markAll = async (read: boolean) => {
    await api.markChaptersRead(chapters.map((c) => c.id), read);
    chaptersQ.refetch();
    qc.invalidateQueries({ queryKey: ["library"] });
    qc.invalidateQueries({ queryKey: ["continue"] });
  };

  if (mangaQ.error) return <ErrorState error={mangaQ.error} onRetry={() => mangaQ.refetch()} />;

  const cover = m ? coverUrl(m.sourceId, m.coverUrl, 480) : null;
  const banner = al?.banner ? anilistImage(al.banner) : null;
  const links = [...(al?.externalLinks ?? []), ...(m?.links ?? [])];

  return (
    <div className="pb-16">
      {/* Backdrop */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[340px] overflow-hidden">
        {banner ? (
          <img src={banner} alt="" className="size-full object-cover opacity-45" />
        ) : (
          cover && <img src={cover} alt="" className="size-full scale-125 object-cover opacity-30 blur-3xl" />
        )}
        <div className="absolute inset-0 bg-gradient-to-b from-panel/20 via-panel/70 to-panel" />
      </div>

      <div className="relative flex gap-8 px-8 pt-10">
        <div className="w-[208px] shrink-0">
          <div className="aspect-[2/3] overflow-hidden rounded-lg shadow-float ring-1 ring-line">
            {m ? <CoverImage src={cover} alt={m.title} className="size-full" eager /> : <Skeleton className="size-full" />}
          </div>
        </div>
        <div className="min-w-0 flex-1 pt-2">
          {!m ? (
            <>
              <Skeleton className="h-9 w-2/3" />
              <Skeleton className="mt-3 h-4 w-1/3" />
              <Skeleton className="mt-6 h-10 w-72" />
            </>
          ) : (
            <>
              <h1 className="selectable text-[32px] leading-[1.15] font-extrabold tracking-[-0.025em] text-balance">{m.title}</h1>
              {m.altTitles[0] && <p className="selectable mt-1.5 truncate text-[14px] text-muted">{m.altTitles[0]}</p>}
              <Credits m={m} />
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                <Chip>
                  <Globe className="size-3.5" /> {source?.name ?? m.sourceId}
                </Chip>
                <Chip>{STATUS_LABEL[m.status] ?? m.status}</Chip>
                {m.year && <Chip>{m.year}</Chip>}
                {m.contentRating && m.contentRating !== "safe" && <Chip>{m.contentRating[0].toUpperCase() + m.contentRating.slice(1)}</Chip>}
                {al?.score != null && (
                  <Chip>
                    <Star className="size-3.5 text-accent" /> {al.score}% on AniList
                  </Chip>
                )}
              </div>

              <div className="mt-6 flex flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  size="lg"
                  icon={<Play className="size-4 fill-current" />}
                  disabled={!resume}
                  onClick={() => resume && navigate(`/read/${resume.chapter.id}`)}
                >
                  {chaptersQ.isLoading ? "Loading chapters" : resume?.label ?? "No readable chapters"}
                </Button>
                <Button
                  size="lg"
                  icon={m.inLibrary ? <BookmarkCheck className="size-4 text-accent" /> : <BookmarkPlus className="size-4" />}
                  onClick={toggleLibrary}
                >
                  {m.inLibrary ? "In library" : "Add to library"}
                </Button>
                {m.inLibrary && (
                  <IconButton label="Categories" onClick={() => setCatDialog(true)}>
                    <Tags className="size-[18px]" />
                  </IconButton>
                )}
                {canDownload && (
                  <Menu
                    label="Download"
                    trigger={(p) => (
                      <IconButton label="Download chapters" {...p}>
                        <ArrowDownToLine className="size-[18px]" />
                      </IconButton>
                    )}
                    items={[
                      { label: "Next unread chapter", onSelect: () => download("next") },
                      { label: "Next 5 unread chapters", onSelect: () => download("next5") },
                      { label: "All unread chapters", onSelect: () => download("unread") },
                      { label: "Every chapter", onSelect: () => download("all") },
                    ]}
                  />
                )}
                <IconButton label="Refresh from source" onClick={refresh} disabled={refreshing}>
                  <RefreshCw className={clsx("size-[18px]", refreshing && "animate-spin")} />
                </IconButton>
                <Menu
                  label="More"
                  trigger={(p) => (
                    <IconButton label="More actions" {...p}>
                      <MoreHorizontal className="size-[18px]" />
                    </IconButton>
                  )}
                  items={[
                    ...(m.url ? [{ label: `Open on ${source?.name ?? "the web"}`, icon: <ExternalIcon className="size-4" />, onSelect: () => openExternal(m.url!) }] : []),
                    { label: "Switch source", icon: <Repeat2 className="size-4" />, onSelect: () => setMigrate(true) },
                    "divider" as const,
                    { label: "Mark every chapter read", icon: <Eye className="size-4" />, onSelect: () => markAll(true) },
                    { label: "Mark every chapter unread", icon: <EyeOff className="size-4" />, onSelect: () => markAll(false) },
                    ...(m.readerSettings
                      ? [
                          {
                            label: "Reset reader settings for this series",
                            icon: <X className="size-4" />,
                            onSelect: () => api.setMangaReaderSettings(id, null).then(() => mangaQ.refetch()),
                          },
                        ]
                      : []),
                  ]}
                />
              </div>
            </>
          )}
        </div>
      </div>

      {m && (
        <div className="relative mt-9 grid gap-10 px-8 xl:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0">
            {(m.description || al?.description) && (
              <div>
                <p className={clsx("selectable max-w-[72ch] text-[14px] leading-relaxed whitespace-pre-line text-ink/90", !expanded && "line-clamp-4")}>
                  {m.description || al?.description}
                </p>
                {(m.description || al?.description || "").length > 280 && (
                  <button onClick={() => setExpanded(!expanded)} className="mt-1 text-[13px] font-semibold text-accent hover:underline">
                    {expanded ? "Show less" : "Show more"}
                  </button>
                )}
              </div>
            )}
            {(m.genres.length > 0 || (al?.genres.length ?? 0) > 0) && (
              <div className="mt-4 flex flex-wrap gap-1.5">
                {(m.genres.length ? m.genres : al!.genres).map((g) => (
                  <Chip key={g}>{g}</Chip>
                ))}
              </div>
            )}
            <ChapterList manga={m} chapters={chapters} loading={chaptersQ.isLoading} error={chaptersQ.error} retry={() => chaptersQ.refetch()} canDownload={canDownload} />
          </div>
          <aside className="space-y-6 xl:pt-1">
            {links.length > 0 && <ExternalLinks links={links} />}
            {al && (
              <button onClick={() => navigate(`/anilist/${al.id}`)} className="flex w-full items-center gap-3 rounded-xl border border-line bg-raised p-3 text-left hover:border-faint/60">
                <CoverImage src={anilistImage(al.cover)} alt={al.title} className="h-16 w-11 shrink-0 rounded" />
                <span className="min-w-0">
                  <span className="block truncate text-[13px] font-semibold">AniList: {al.title}</span>
                  <span className="block text-[12px] text-muted">
                    {al.score ? `${al.score}% rating, ` : ""}
                    {al.recommendations.length} recommendations
                  </span>
                </span>
              </button>
            )}
          </aside>
        </div>
      )}

      {catDialog && m && <SetCategoriesDialog mangaIds={[id]} initial={m.categories} onClose={() => setCatDialog(false)} onDone={() => mangaQ.refetch()} />}
      {migrate && m && <MigrateDialog manga={m} onClose={() => setMigrate(false)} />}
    </div>
  );
}

function Credits({ m }: { m: Manga }) {
  const authors = m.authors.join(", ");
  const artists = m.artists.filter((a) => !m.authors.includes(a)).join(", ");
  if (!authors && !artists) return null;
  return (
    <p className="selectable mt-2 text-[13.5px] text-muted">
      {authors && <>By <span className="font-semibold text-ink">{authors}</span></>}
      {artists && (
        <>
          {authors ? ", art by " : "Art by "}
          <span className="font-semibold text-ink">{artists}</span>
        </>
      )}
    </p>
  );
}

// ---------------------------------------------------------------------------
// Chapter list
// ---------------------------------------------------------------------------

const ROW_HEIGHT = 62;

function ChapterList({
  manga,
  chapters,
  loading,
  error,
  retry,
  canDownload,
}: {
  manga: Manga;
  chapters: Chapter[];
  loading: boolean;
  error: unknown;
  retry: () => void;
  canDownload: boolean;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<ChapterFilter>("all");
  const [oldestFirst, setOldestFirst] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const listRef = useRef<HTMLDivElement>(null);
  const scrollEl = useScrollElement();

  const visible = useMemo(() => {
    let list = chapters;
    if (filter === "unread") list = list.filter((c) => !c.read);
    if (filter === "downloaded") list = list.filter((c) => c.downloadStatus === "done");
    if (filter === "bookmarked") list = list.filter((c) => c.bookmark);
    return oldestFirst ? [...list].reverse() : list;
  }, [chapters, filter, oldestFirst]);

  const languages = useMemo(() => new Set(chapters.map((c) => c.language).filter(Boolean)), [chapters]);
  const margin = useScrollMargin(listRef, scrollEl, [visible.length > 0, loading]);
  const virtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => scrollEl,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
    scrollMargin: margin,
  });

  const update = (patch: (c: Chapter) => Partial<Chapter>, ids: Set<number>) =>
    qc.setQueryData<Chapter[]>(["chapters", manga.id], (old) => old?.map((c) => (ids.has(c.id) ? { ...c, ...patch(c) } : c)));
  const afterChange = () => {
    qc.invalidateQueries({ queryKey: ["library"] });
    qc.invalidateQueries({ queryKey: ["continue"] });
    qc.invalidateQueries({ queryKey: ["updates"] });
  };

  const actions = {
    open: (c: Chapter) => {
      if (selecting) {
        const next = new Set(selected);
        if (next.has(c.id)) next.delete(c.id);
        else next.add(c.id);
        setSelected(next);
      } else if (c.externalUrl && !c.pageCount) openExternal(c.externalUrl);
      else navigate(`/read/${c.id}`);
    },
    setRead: async (ids: number[], read: boolean) => {
      await api.markChaptersRead(ids, read);
      update(() => (read ? { read: true, isNew: false } : { read: false, lastPage: 0 }), new Set(ids));
      afterChange();
    },
    previousRead: async (c: Chapter) => {
      await api.markPreviousRead(c.id);
      const older = new Set(chapters.filter((x) => x.sourceOrder > c.sourceOrder).map((x) => x.id));
      update(() => ({ read: true, isNew: false }), older);
      afterChange();
    },
    bookmark: async (ids: number[], on: boolean) => {
      await api.setChaptersBookmark(ids, on);
      update(() => ({ bookmark: on }), new Set(ids));
    },
    download: async (ids: number[]) => {
      try {
        await api.enqueueDownloads(ids);
        update(() => ({ downloadStatus: "queued", downloadProgress: 0 }), new Set(ids));
      } catch (e) {
        toast.error(errorMessage(e));
      }
    },
    deleteDownload: async (ids: number[]) => {
      await api.deleteDownloads(ids);
      update(() => ({ downloadStatus: null, downloadProgress: null }), new Set(ids));
      afterChange();
    },
  };

  const endSelection = () => {
    setSelecting(false);
    setSelected(new Set());
  };
  const sel = [...selected];

  return (
    <section className="mt-9">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[19px] font-bold tracking-[-0.01em]">
          Chapters
          {chapters.length > 0 && <span className="tabular ml-2 text-[14px] font-medium text-faint">{chapters.length}</span>}
        </h2>
        <div className="flex items-center gap-1.5">
          <Segmented
            size="sm"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "All" },
              { value: "unread", label: "Unread" },
              ...(canDownload || chapters.some((c) => c.downloadStatus) ? [{ value: "downloaded" as const, label: "Downloaded" }] : []),
              { value: "bookmarked", label: "Bookmarked" },
            ]}
          />
          <IconButton label={oldestFirst ? "Showing oldest first" : "Showing newest first"} size="sm" onClick={() => setOldestFirst(!oldestFirst)}>
            <ArrowUpDown className="size-4" />
          </IconButton>
          <IconButton label={selecting ? "Stop selecting" : "Select chapters"} size="sm" active={selecting} onClick={() => (selecting ? endSelection() : setSelecting(true))}>
            <ListChecks className="size-4" />
          </IconButton>
        </div>
      </div>

      {loading ? (
        <div className="space-y-2 pt-2">
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-[50px]" />
          ))}
        </div>
      ) : error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : visible.length === 0 ? (
        <EmptyState title={chapters.length ? "No chapters match this filter" : "No chapters yet"}>
          {chapters.length === 0 && manga.sourceId === "mangadex" && "MangaDex has no chapters in your selected languages. Change languages in Sources."}
        </EmptyState>
      ) : (
        <div ref={listRef} className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((row) => {
            const c = visible[row.index];
            return (
              <div key={c.id} className="absolute inset-x-0" style={{ height: ROW_HEIGHT, transform: `translateY(${row.start - margin}px)` }}>
                <ChapterRow
                  c={c}
                  showLanguage={languages.size > 1}
                  canDownload={canDownload}
                  selecting={selecting}
                  selected={selected.has(c.id)}
                  actions={actions}
                />
              </div>
            );
          })}
        </div>
      )}

      {selecting && (
        <div className="animate-rise fixed bottom-6 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-2xl border border-line bg-raised p-1.5 pl-4 shadow-float">
          <span className="tabular mr-2 text-[13px] font-semibold">{selected.size} selected</span>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set(visible.map((c) => c.id)))}>
            Select all
          </Button>
          <Button size="sm" variant="ghost" icon={<Eye className="size-4" />} disabled={!sel.length} onClick={() => actions.setRead(sel, true).then(endSelection)}>
            Read
          </Button>
          <Button size="sm" variant="ghost" icon={<EyeOff className="size-4" />} disabled={!sel.length} onClick={() => actions.setRead(sel, false).then(endSelection)}>
            Unread
          </Button>
          <Button size="sm" variant="ghost" icon={<Bookmark className="size-4" />} disabled={!sel.length} onClick={() => actions.bookmark(sel, true).then(endSelection)}>
            Bookmark
          </Button>
          {canDownload && (
            <Button size="sm" variant="ghost" icon={<ArrowDownToLine className="size-4" />} disabled={!sel.length} onClick={() => actions.download(sel).then(endSelection)}>
              Download
            </Button>
          )}
          {chapters.some((c) => selected.has(c.id) && c.downloadStatus) && (
            <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => actions.deleteDownload(sel).then(endSelection)}>
              Delete download
            </Button>
          )}
          <IconButton label="Stop selecting" size="sm" onClick={endSelection}>
            <X className="size-4" />
          </IconButton>
        </div>
      )}
    </section>
  );
}

type Actions = {
  open: (c: Chapter) => void;
  setRead: (ids: number[], read: boolean) => Promise<void>;
  previousRead: (c: Chapter) => Promise<void>;
  bookmark: (ids: number[], on: boolean) => Promise<void>;
  download: (ids: number[]) => Promise<void>;
  deleteDownload: (ids: number[]) => Promise<void>;
};

const ChapterRow = memo(function ChapterRow({
  c,
  showLanguage,
  canDownload,
  selecting,
  selected,
  actions,
}: {
  c: Chapter;
  showLanguage: boolean;
  canDownload: boolean;
  selecting: boolean;
  selected: boolean;
  actions: Actions;
}) {
  const external = !!c.externalUrl && !c.pageCount;
  const progress = !c.read && c.lastPage > 0 && c.pageCount ? `Page ${c.lastPage + 1} of ${c.pageCount}` : null;
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => actions.open(c)}
      onKeyDown={(e) => e.key === "Enter" && actions.open(c)}
      className={clsx(
        "group flex h-[56px] items-center gap-3 rounded-lg px-3 transition-colors",
        selected ? "bg-accent/12" : "hover:bg-raised",
      )}
    >
      {selecting && (
        <span className={clsx("flex size-5 shrink-0 items-center justify-center rounded-[5px] border", selected ? "border-accent bg-accent text-accent-ink" : "border-faint")}>
          {selected && <Check className="size-3.5" strokeWidth={3} />}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className={clsx("flex items-center gap-1.5 truncate text-[13.5px] font-semibold", c.read ? "text-faint" : "text-ink")}>
          {c.isNew && !c.read && <span className="size-1.5 shrink-0 rounded-full bg-accent" title="New" />}
          {c.bookmark && <Bookmark className="size-3.5 shrink-0 fill-accent text-accent" />}
          <span className="truncate">{c.name}</span>
          {external && <ExternalIcon className="size-3.5 shrink-0 text-faint" />}
        </div>
        <div className="mt-0.5 flex items-center gap-2 truncate text-[12px] text-faint">
          {showLanguage && c.language && <span className="rounded bg-line px-1 text-[10.5px] font-bold text-muted uppercase">{c.language}</span>}
          {c.scanlator && <span className="truncate">{c.scanlator}</span>}
          {c.uploadedAt && <span className="shrink-0" title={shortDate(c.uploadedAt)}>{relativeTime(c.uploadedAt)}</span>}
          {progress && <span className="tabular shrink-0 font-semibold text-accent">{progress}</span>}
          {external && <span className="shrink-0">Read on the publisher's site</span>}
        </div>
      </div>
      {!selecting && (
        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100" onClick={(e) => e.stopPropagation()}>
          <IconButton size="sm" label={c.read ? "Mark unread" : "Mark read"} onClick={() => actions.setRead([c.id], !c.read)}>
            {c.read ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </IconButton>
          <IconButton size="sm" label="Mark this and earlier chapters read" onClick={() => actions.previousRead(c)}>
            <CheckCheck className="size-4" />
          </IconButton>
          <IconButton size="sm" label={c.bookmark ? "Remove bookmark" : "Bookmark"} onClick={() => actions.bookmark([c.id], !c.bookmark)}>
            <Bookmark className={clsx("size-4", c.bookmark && "fill-current")} />
          </IconButton>
        </div>
      )}
      {!selecting && (canDownload || c.downloadStatus) && !external && (
        <div onClick={(e) => e.stopPropagation()}>
          <DownloadButton c={c} actions={actions} />
        </div>
      )}
    </div>
  );
});

function DownloadButton({ c, actions }: { c: Chapter; actions: Actions }) {
  switch (c.downloadStatus) {
    case "done":
      return (
        <Menu
          label="Downloaded chapter"
          trigger={(p) => (
            <IconButton size="sm" label="Downloaded" {...p}>
              <CircleCheck className="size-[18px] text-accent" />
            </IconButton>
          )}
          items={[{ label: "Delete download", icon: <Trash2 className="size-4" />, danger: true, onSelect: () => actions.deleteDownload([c.id]) }]}
        />
      );
    case "queued":
      return (
        <IconButton size="sm" label="Queued. Click to cancel." onClick={() => actions.deleteDownload([c.id])}>
          <Clock className="size-[18px]" />
        </IconButton>
      );
    case "downloading": {
      const pct = c.downloadTotal ? (c.downloadProgress ?? 0) / c.downloadTotal : 0;
      return (
        <IconButton size="sm" label={`Downloading ${Math.round(pct * 100)}%. Click to cancel.`} onClick={() => actions.deleteDownload([c.id])}>
          {c.downloadTotal ? <ProgressRing value={pct} /> : <Spinner className="size-4" />}
        </IconButton>
      );
    }
    case "error":
      return (
        <IconButton size="sm" label="Download failed. Click to retry." onClick={() => actions.download([c.id])}>
          <AlertCircle className="size-[18px] text-red-400" />
        </IconButton>
      );
    default:
      return (
        <IconButton size="sm" label="Download" onClick={() => actions.download([c.id])}>
          <ArrowDownToLine className="size-[18px]" />
        </IconButton>
      );
  }
}

function ProgressRing({ value }: { value: number }) {
  const r = 7.5;
  const len = 2 * Math.PI * r;
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" className="-rotate-90">
      <circle cx="10" cy="10" r={r} fill="none" stroke="var(--line)" strokeWidth="2.5" />
      <circle cx="10" cy="10" r={r} fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeDasharray={len} strokeDashoffset={len * (1 - value)} strokeLinecap="round" />
    </svg>
  );
}
