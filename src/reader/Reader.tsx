import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getCurrentWindow } from "@tauri-apps/api/window";
import clsx from "clsx";
import {
  ArrowLeft,
  Bookmark,
  ChevronFirst,
  ChevronLast,
  Columns2,
  ExternalLink,
  Maximize,
  Minimize,
  RectangleVertical,
  Settings2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { openExternal } from "../components/ExternalLinks";
import { Button, Spinner } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { pageUrl } from "../lib/images";
import type { Chapter, Manga, ReaderChapter, ReaderSettings, ReadingMode } from "../lib/types";
import { useSettings } from "../stores/settings";
import { buildSpreads, PagedView, type Dims, type PagedHandle } from "./PagedView";
import { ReaderSettingsPanel } from "./ReaderSettingsPanel";
import { VerticalView, type VerticalHandle } from "./VerticalView";

const appWindow = getCurrentWindow();

export default function Reader() {
  const { chapterId } = useParams();
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    appWindow.isFullscreen().then(setFullscreen);
    return () => {
      appWindow.setFullscreen(false).catch(() => {});
    };
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const next = !(await appWindow.isFullscreen());
    await appWindow.setFullscreen(next);
    setFullscreen(next);
  }, []);

  return <ReaderLoader key={chapterId} chapterId={Number(chapterId)} fullscreen={fullscreen} toggleFullscreen={toggleFullscreen} />;
}

function backgroundColor(bg: ReaderSettings["background"]) {
  return bg === "black" ? "#000" : bg === "gray" ? "#2a2a2d" : bg === "white" ? "#f3f3f1" : "var(--panel)";
}

function ReaderLoader({ chapterId, fullscreen, toggleFullscreen }: { chapterId: number; fullscreen: boolean; toggleFullscreen: () => void }) {
  const navigate = useNavigate();
  const bg = useSettings((s) => s.settings.reader.background);
  const q = useQuery({
    queryKey: ["reader", chapterId],
    queryFn: () => api.getReaderChapter(chapterId),
    staleTime: 5 * 60_000,
    retry: false,
  });

  if (q.data) return <ReaderBody data={q.data} fullscreen={fullscreen} toggleFullscreen={toggleFullscreen} />;

  const msg = q.error ? errorMessage(q.error) : "";
  const external = msg.match(/official site: (\S+)/)?.[1];
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 text-center" style={{ background: backgroundColor(bg) }}>
      {q.isLoading ? (
        <>
          <Spinner className="size-7" />
          <p className="text-[13px] text-white/50">Loading chapter</p>
        </>
      ) : (
        <div className="max-w-md rounded-2xl border border-line bg-panel p-7 text-ink">
          <h2 className="text-[17px] font-bold">{external ? "Read this chapter on the publisher's site" : "This chapter didn't open"}</h2>
          <p className="selectable mt-2 text-[13.5px] text-muted">
            {external ? "It is published officially and can't be read inside Yomu." : msg}
          </p>
          <div className="mt-5 flex justify-center gap-2">
            <Button variant="ghost" onClick={() => navigate(-1)}>
              Go back
            </Button>
            {external ? (
              <Button variant="primary" icon={<ExternalLink className="size-4" />} onClick={() => openExternal(external)}>
                Open publisher's site
              </Button>
            ) : (
              <Button variant="primary" onClick={() => q.refetch()}>
                Try again
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function isStrip(m: Manga) {
  return m.genres.some((g) => /long strip|webtoon/i.test(g));
}

function shortName(c: Chapter | undefined) {
  return c ? c.name : "";
}

function ReaderBody({ data, fullscreen, toggleFullscreen }: { data: ReaderChapter; fullscreen: boolean; toggleFullscreen: () => void }) {
  const { chapter, manga, pageCount, revision, prevId, nextId } = data;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [search] = useSearchParams();
  const global = useSettings((s) => s.settings.reader);
  const updateReader = useSettings((s) => s.updateReader);
  const [series, setSeries] = useState<Partial<ReaderSettings>>(manga.readerSettings ?? {});
  const autoVertical = global.autoVerticalForStrips && !series.mode && isStrip(manga);
  const rs: ReaderSettings = { ...global, ...(autoVertical ? { mode: "vertical" as ReadingMode } : {}), ...series };
  const vertical = rs.mode === "vertical";
  const rtl = rs.mode === "rtl";

  const { data: chapterList } = useQuery({ queryKey: ["chapters", manga.id], queryFn: () => api.getChapters(manga.id), staleTime: 60_000 });
  const nextChapter = chapterList?.find((c) => c.id === nextId);
  const prevChapter = chapterList?.find((c) => c.id === prevId);

  const urls = useMemo(() => Array.from({ length: pageCount }, (_, i) => pageUrl(chapter.id, i, revision)), [chapter.id, pageCount, revision]);
  const clamp = (n: number) => Math.max(0, Math.min(pageCount - 1, Number.isFinite(n) ? n : 0));
  const [initialPage] = useState(() => {
    const p = search.get("page");
    if (p === "last") return pageCount - 1;
    if (p) return clamp(Number(p));
    if (chapter.read && chapter.lastPage >= pageCount - 1) return 0;
    return clamp(chapter.lastPage);
  });

  const [page, setPage] = useState(initialPage);
  const [dims, setDims] = useState<Record<number, Dims>>({});
  const [ui, setUi] = useState(true);
  const [panel, setPanel] = useState(false);
  const [transition, setTransition] = useState<null | "next" | "prev">(null);
  const [bookmark, setBookmark] = useState(chapter.bookmark);
  const [win, setWin] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [cursorHidden, setCursorHidden] = useState(false);
  const paged = useRef<PagedHandle>(null);
  const strip = useRef<VerticalHandle>(null);

  useEffect(() => {
    const onResize = () => setWin({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onResize);
    const t = setTimeout(() => setUi(false), 2200);
    return () => {
      window.removeEventListener("resize", onResize);
      clearTimeout(t);
    };
  }, []);

  // Hide the cursor while reading.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const onMove = () => {
      setCursorHidden(false);
      clearTimeout(t);
      t = setTimeout(() => setCursorHidden(true), 2000);
    };
    window.addEventListener("mousemove", onMove);
    return () => {
      window.removeEventListener("mousemove", onMove);
      clearTimeout(t);
    };
  }, []);

  const onDims = useCallback((i: number, d: Dims) => {
    setDims((prev) => (prev[i] && prev[i].w === d.w && prev[i].h === d.h ? prev : { ...prev, [i]: d }));
  }, []);

  const double = !vertical && (rs.layout === "double" || (rs.layout === "auto" && win.w > win.h * 1.15));
  const spreads = useMemo(() => buildSpreads(pageCount, double, dims, rs.coverAlone), [pageCount, double, dims, rs.coverAlone]);
  const spreadIndex = Math.max(0, spreads.findIndex((s) => s.includes(page)));
  const spread = spreads[spreadIndex] ?? [page];
  const lastVisible = vertical ? page : spread[spread.length - 1];
  const finished = lastVisible >= pageCount - 1;

  // ---- progress ---------------------------------------------------------
  const progress = useRef({ page, finished });
  progress.current = { page, finished };
  useEffect(() => {
    const t = setTimeout(() => {
      api.saveProgress(chapter.id, page, pageCount, finished).catch(() => {});
    }, 500);
    return () => clearTimeout(t);
  }, [chapter.id, page, pageCount, finished]);
  useEffect(
    () => () => {
      api
        .saveProgress(chapter.id, progress.current.page, pageCount, progress.current.finished)
        .catch(() => {})
        .finally(() => {
          for (const key of [["chapters", manga.id], ["continue"], ["library"], ["history"], ["updates"], ["overview"]])
            qc.invalidateQueries({ queryKey: key });
        });
    },
    [chapter.id, pageCount, manga.id, qc],
  );

  // ---- preloading -------------------------------------------------------
  const preloaded = useRef<HTMLImageElement[]>([]);
  useEffect(() => {
    if (vertical) return;
    const start = spread[spread.length - 1] + 1;
    const end = Math.min(pageCount, start + rs.preload * (double ? 2 : 1));
    const imgs: HTMLImageElement[] = [];
    for (let i = start; i < end; i++) {
      const img = new Image();
      img.decoding = "async";
      img.src = urls[i];
      imgs.push(img);
    }
    if (spread[0] > 0) {
      const img = new Image();
      img.src = urls[spread[0] - 1];
      imgs.push(img);
    }
    preloaded.current = imgs;
  }, [spread, pageCount, rs.preload, double, urls, vertical]);

  // Fetch the next chapter's page list and first pages near the end.
  useEffect(() => {
    if (!nextId || lastVisible < pageCount - 3) return;
    qc.prefetchQuery({ queryKey: ["reader", nextId], queryFn: () => api.getReaderChapter(nextId), staleTime: 5 * 60_000 })
      .then(() => {
        const next = qc.getQueryData<ReaderChapter>(["reader", nextId]);
        if (!next) return;
        for (let i = 0; i < Math.min(2, next.pageCount); i++) {
          const img = new Image();
          img.src = pageUrl(next.chapter.id, i, next.revision);
          preloaded.current.push(img);
        }
      })
      .catch(() => {});
  }, [nextId, lastVisible, pageCount, qc]);

  // ---- navigation -------------------------------------------------------
  const goChapter = useCallback(
    (id: number | null, atEnd = false) => {
      if (id) navigate(`/read/${id}${atEnd ? "?page=last" : ""}`, { replace: true });
      else navigate(`/manga/${manga.id}`, { replace: true });
    },
    [navigate, manga.id],
  );

  const next = useCallback(() => {
    if (vertical) return strip.current?.scrollBy(window.innerHeight * 0.85);
    if (transition === "prev") return setTransition(null);
    if (transition === "next") return goChapter(nextId);
    if (spreadIndex < spreads.length - 1) setPage(spreads[spreadIndex + 1][0]);
    else setTransition("next");
  }, [vertical, transition, spreadIndex, spreads, goChapter, nextId]);

  const prev = useCallback(() => {
    if (vertical) return strip.current?.scrollBy(-window.innerHeight * 0.85);
    if (transition === "next") return setTransition(null);
    if (transition === "prev") return prevId ? goChapter(prevId, true) : setTransition(null);
    if (spreadIndex > 0) setPage(spreads[spreadIndex - 1][0]);
    else setTransition("prev");
  }, [vertical, transition, spreadIndex, spreads, goChapter, prevId]);

  const jump = useCallback(
    (i: number) => {
      setTransition(null);
      const p = clamp(i);
      if (vertical) strip.current?.scrollToPage(p);
      setPage(p);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [vertical, pageCount],
  );

  const zoomBy = useCallback((d: number) => updateReader({ zoom: Math.max(0.5, Math.min(3, Math.round((rs.zoom + d) * 100) / 100)) }), [rs.zoom, updateReader]);
  const setMode = (mode: ReadingMode) => {
    const s = { ...series, mode };
    setSeries(s);
    setTransition(null);
    api.setMangaReaderSettings(manga.id, s).catch(() => {});
  };
  const leave = useCallback(() => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate(`/manga/${manga.id}`, { replace: true });
  }, [navigate, manga.id]);

  const onZone = useCallback(
    (zone: "left" | "center" | "right") => {
      if (panel) return setPanel(false);
      if (zone === "center" || !rs.tapZones) return setUi((v) => !v);
      const forward = zone === "right" ? !rtl : rtl;
      if (forward) next();
      else prev();
    },
    [panel, rs.tapZones, rtl, next, prev],
  );

  // ---- keyboard ---------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" && (t as HTMLInputElement).type !== "range") return;
      const k = e.key;
      const fwdKey = rtl ? "ArrowLeft" : "ArrowRight";
      const backKey = rtl ? "ArrowRight" : "ArrowLeft";
      if (k === fwdKey || k === "d" || k === "D") {
        e.preventDefault();
        if (vertical) jump(page + 1);
        else next();
      } else if (k === backKey || k === "a" || k === "A") {
        e.preventDefault();
        if (vertical) jump(page - 1);
        else prev();
      } else if (k === "ArrowDown" || k === "PageDown" || (k === " " && !e.shiftKey)) {
        e.preventDefault();
        if (vertical) strip.current?.scrollBy(k === "ArrowDown" ? 160 : window.innerHeight * 0.85);
        else if (!paged.current?.scrollBy(window.innerHeight * 0.8)) next();
      } else if (k === "ArrowUp" || k === "PageUp" || (k === " " && e.shiftKey)) {
        e.preventDefault();
        if (vertical) strip.current?.scrollBy(k === "ArrowUp" ? -160 : -window.innerHeight * 0.85);
        else if (!paged.current?.scrollBy(-window.innerHeight * 0.8)) prev();
      } else if (k === "Home") jump(0);
      else if (k === "End") jump(pageCount - 1);
      else if (k === "]") goChapter(nextId);
      else if (k === "[" && prevId) goChapter(prevId);
      else if (k === "f" || k === "F" || k === "F11") {
        e.preventDefault();
        toggleFullscreen();
      } else if (k === "m" || k === "M" || k === "Enter") setUi((v) => !v);
      else if (k === "+" || k === "=") zoomBy(0.1);
      else if (k === "-") zoomBy(-0.1);
      else if (k === "0") updateReader({ zoom: 1 });
      else if (k === "Escape") {
        if (panel) setPanel(false);
        else if (fullscreen) toggleFullscreen();
        else leave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rtl, vertical, next, prev, jump, page, pageCount, goChapter, nextId, prevId, toggleFullscreen, zoomBy, updateReader, panel, fullscreen, leave]);

  const toggleBookmark = async () => {
    await api.setChaptersBookmark([chapter.id], !bookmark);
    setBookmark(!bookmark);
  };

  const background = backgroundColor(rs.background);
  const light = rs.background === "white";
  const pageLabel = spread.length === 2 && !vertical ? `${spread[0] + 1}-${spread[1] + 1}` : String(page + 1);

  const endBlock = (
    <TransitionCard
      light={light}
      kind="next"
      current={chapter}
      other={nextChapter}
      hasOther={!!nextId}
      onGo={() => goChapter(nextId)}
      onBack={() => navigate(`/manga/${manga.id}`, { replace: true })}
    />
  );

  return (
    <div className={clsx("relative h-full overflow-hidden select-none", cursorHidden && !ui && !panel && "cursor-none")} style={{ background }}>
      <div className="absolute inset-0" style={{ filter: rs.brightness !== 100 ? `brightness(${rs.brightness / 100})` : undefined }}>
        {vertical ? (
          <VerticalView
            ref={strip}
            urls={urls}
            initialPage={initialPage}
            width={rs.verticalWidth}
            gap={rs.verticalGap}
            zoom={rs.zoom}
            preload={rs.preload}
            dims={dims}
            onDims={onDims}
            onPage={setPage}
            onToggleUi={() => (panel ? setPanel(false) : setUi((v) => !v))}
            onZoom={zoomBy}
            header={
              prevId ? (
                <div className="flex justify-center py-10">
                  <Button variant="ghost" onClick={(e) => (e.stopPropagation(), goChapter(prevId, true))} className={light ? "text-black/60" : "text-white/60"}>
                    Previous chapter: {shortName(prevChapter) || "open"}
                  </Button>
                </div>
              ) : undefined
            }
            footer={<div onClick={(e) => e.stopPropagation()} className="py-16">{endBlock}</div>}
          />
        ) : transition ? (
          <div className="absolute inset-0 flex items-center justify-center" onMouseUp={(e) => e.button === 0 && onZone(e.clientX / window.innerWidth < 0.33 ? "left" : e.clientX / window.innerWidth > 0.67 ? "right" : "center")}>
            {transition === "next" ? (
              endBlock
            ) : (
              <TransitionCard
                light={light}
                kind="prev"
                current={chapter}
                other={prevChapter}
                hasOther={!!prevId}
                onGo={() => goChapter(prevId, true)}
                onBack={() => setTransition(null)}
              />
            )}
          </div>
        ) : (
          <PagedView
            ref={paged}
            spread={spread}
            urls={urls}
            rtl={rtl}
            fit={rs.fit}
            zoom={rs.zoom}
            onDims={onDims}
            onClickZone={onZone}
            onWheelPage={(d) => (d > 0 ? next() : prev())}
            onZoom={zoomBy}
            wheelPaging={rs.wheelPaging}
          />
        )}
      </div>

      {/* Hidden next-spread images keep decoded pages ready. */}
      {!vertical && !transition && (
        <div aria-hidden className="pointer-events-none absolute size-0 overflow-hidden opacity-0">
          {(spreads[spreadIndex + 1] ?? []).map((i) => (
            <img key={i} src={urls[i]} alt="" decoding="async" onLoad={(e) => onDims(i, { w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />
          ))}
        </div>
      )}

      {rs.showPageNumber && !ui && !transition && (
        <div className="tabular pointer-events-none absolute right-4 bottom-3 rounded-full bg-black/55 px-3 py-1 text-[12px] font-semibold text-white/85">
          {pageLabel} / {pageCount}
        </div>
      )}

      {/* Top bar */}
      <div
        className={clsx(
          "absolute inset-x-0 top-0 z-20 transition-[transform,opacity] duration-200 ease-out-quint",
          ui ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-full opacity-0",
        )}
      >
        <div data-tauri-drag-region className="flex h-14 items-center gap-2 border-b border-line bg-panel/95 px-3 text-ink backdrop-blur">
          <BarButton label="Back to series (Esc)" onClick={leave}>
            <ArrowLeft className="size-[18px]" />
          </BarButton>
          <div data-tauri-drag-region className="min-w-0 flex-1 px-1">
            <div data-tauri-drag-region className="truncate text-[12px] text-muted">{manga.title}</div>
            <div data-tauri-drag-region className="truncate text-[14px] font-bold">{chapter.name}</div>
          </div>
          {chapterList && chapterList.length > 1 && (
            <select
              aria-label="Jump to chapter"
              value={chapter.id}
              onChange={(e) => goChapter(Number(e.target.value))}
              className="h-8 max-w-[220px] rounded-lg border border-line bg-sunken px-2 text-[12.5px] text-ink focus:outline-none"
            >
              {[...chapterList].reverse().map((c) => (
                <option key={c.id} value={c.id} disabled={!!c.externalUrl && !c.pageCount}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
          <BarButton label={bookmark ? "Remove bookmark" : "Bookmark chapter"} onClick={toggleBookmark} active={bookmark}>
            <Bookmark className={clsx("size-[18px]", bookmark && "fill-current")} />
          </BarButton>
          <BarButton label="Reader settings" onClick={() => setPanel((v) => !v)} active={panel}>
            <Settings2 className="size-[18px]" />
          </BarButton>
          <BarButton label={fullscreen ? "Exit full screen (F)" : "Full screen (F)"} onClick={toggleFullscreen}>
            {fullscreen ? <Minimize className="size-[18px]" /> : <Maximize className="size-[18px]" />}
          </BarButton>
        </div>
      </div>

      {/* Bottom bar */}
      <div
        className={clsx(
          "absolute inset-x-0 bottom-0 z-20 flex justify-center p-4 transition-[transform,opacity] duration-200 ease-out-quint",
          ui ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-full opacity-0",
        )}
      >
        <div className="flex w-full max-w-[860px] items-center gap-2 rounded-2xl border border-line bg-panel/95 px-3 py-2 text-ink shadow-float backdrop-blur">
          {/* In right-to-left reading, forward is to the left: mirror the chapter controls. */}
          <div className={clsx("flex min-w-0 flex-1 items-center gap-2", rtl && "flex-row-reverse")}>
          <BarButton label="Previous chapter ([)" disabled={!prevId} onClick={() => goChapter(prevId, true)}>
            {rtl ? <ChevronLast className="size-[18px]" /> : <ChevronFirst className="size-[18px]" />}
          </BarButton>
          <span className="tabular w-16 text-center text-[12.5px] font-semibold">
            {pageLabel} / {pageCount}
          </span>
          <input
            type="range"
            aria-label="Page"
            min={0}
            max={Math.max(0, pageCount - 1)}
            value={page}
            dir={rtl ? "rtl" : "ltr"}
            onChange={(e) => jump(Number(e.target.value))}
            className="flex-1"
          />
          <BarButton label="Next chapter (])" disabled={!nextId} onClick={() => goChapter(nextId)}>
            {rtl ? <ChevronFirst className="size-[18px]" /> : <ChevronLast className="size-[18px]" />}
          </BarButton>
          </div>
          <span className="mx-1 h-6 w-px bg-line" />
          <div className="flex rounded-lg border border-line bg-sunken p-0.5">
            {(["rtl", "ltr", "vertical"] as ReadingMode[]).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                title={m === "rtl" ? "Right to left" : m === "ltr" ? "Left to right" : "Vertical scroll"}
                className={clsx("h-7 rounded-md px-2.5 text-[12px] font-bold", rs.mode === m ? "bg-raised text-ink shadow-sm" : "text-muted hover:text-ink")}
              >
                {m === "rtl" ? "RTL" : m === "ltr" ? "LTR" : "Strip"}
              </button>
            ))}
          </div>
          {!vertical && (
            <BarButton
              label={double ? "Show one page" : "Show two pages"}
              onClick={() => updateReader({ layout: double ? "single" : "double" })}
            >
              {double ? <Columns2 className="size-[18px]" /> : <RectangleVertical className="size-[18px]" />}
            </BarButton>
          )}
        </div>
      </div>

      {panel && <ReaderSettingsPanel settings={rs} onChange={updateReader} onModeChange={setMode} onClose={() => setPanel(false)} />}
    </div>
  );
}

function BarButton({ label, onClick, children, active, disabled }: { label: string; onClick: () => void; children: ReactNode; active?: boolean; disabled?: boolean }) {
  return (
    <button
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={clsx(
        "flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors disabled:opacity-30",
        active ? "bg-accent/15 text-accent" : "text-muted hover:bg-raised hover:text-ink",
      )}
    >
      {children}
    </button>
  );
}

function TransitionCard({
  kind,
  current,
  other,
  hasOther,
  onGo,
  onBack,
  light,
}: {
  kind: "next" | "prev";
  current: Chapter;
  other: Chapter | undefined;
  hasOther: boolean;
  onGo: () => void;
  onBack: () => void;
  light: boolean;
}) {
  const muted = light ? "text-black/55" : "text-white/55";
  const strong = light ? "text-black" : "text-white";
  return (
    <div className="mx-auto max-w-md px-6 text-center" onMouseUp={(e) => e.stopPropagation()}>
      <p className={clsx("text-[13px]", muted)}>{kind === "next" ? "Finished" : "Start of"}</p>
      <p className={clsx("mt-1 text-[17px] font-bold", strong)}>{current.name}</p>
      <div className={clsx("mx-auto my-6 h-px w-16", light ? "bg-black/15" : "bg-white/15")} />
      {hasOther ? (
        <>
          <p className={clsx("text-[13px]", muted)}>{kind === "next" ? "Next" : "Previous"}</p>
          <p className={clsx("mt-1 text-[17px] font-bold", strong)}>{other?.name ?? "Chapter"}</p>
          {other?.scanlator && <p className={clsx("mt-0.5 text-[12.5px]", muted)}>{other.scanlator}</p>}
          <div className="mt-6 flex justify-center gap-2">
            <Button variant="primary" size="lg" onClick={onGo}>
              {kind === "next" ? "Read next chapter" : "Read previous chapter"}
            </Button>
          </div>
          <p className={clsx("mt-3 text-[12px]", muted)}>Or keep turning pages.</p>
        </>
      ) : (
        <>
          <p className={clsx("text-[15px] font-semibold", strong)}>{kind === "next" ? "You're caught up." : "This is the first chapter."}</p>
          <div className="mt-6">
            <Button size="lg" onClick={onBack}>
              {kind === "next" ? "Back to series" : "Back to reading"}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
