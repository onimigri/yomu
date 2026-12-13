import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import clsx from "clsx";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Blocks,
  Compass,
  FileArchive,
  History as HistoryIcon,
  House,
  LibraryBig,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings2,
  Square,
  X,
} from "lucide-react";
import { Suspense, useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { ScrollContext } from "../hooks/useScroll";
import { api } from "../lib/api";
import type { DownloadEvent, LibraryUpdateEvent } from "../lib/types";
import { useSettings } from "../stores/settings";
import { toast, useUi } from "../stores/ui";
import { ImportDialog } from "./ImportDialog";
import { ProgressBar, Spinner } from "./ui";

const appWindow = getCurrentWindow();

export function Layout() {
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  useScrollRestoration(scrollEl);
  useAppEvents();
  const [dropPaths, setDropPaths] = useState<string[] | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const un = getCurrentWebview().onDragDropEvent((e) => {
      if (e.payload.type === "enter" || e.payload.type === "over") setDragging(true);
      else if (e.payload.type === "leave") setDragging(false);
      else if (e.payload.type === "drop") {
        setDragging(false);
        if (e.payload.paths.length) setDropPaths(e.payload.paths);
      }
    });
    return () => {
      un.then((f) => f());
    };
  }, []);

  return (
    <div className="flex h-full bg-bg">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Titlebar />
        <main className="relative min-h-0 flex-1 overflow-hidden rounded-tl-xl border-t border-l border-line bg-panel">
          <div ref={setScrollEl} id="main-scroll" className="h-full overflow-x-hidden overflow-y-auto">
            <ScrollContext.Provider value={scrollEl}>
              <Suspense
                fallback={
                  <div className="flex h-64 items-center justify-center">
                    <Spinner />
                  </div>
                }
              >
                <Outlet />
              </Suspense>
            </ScrollContext.Provider>
          </div>
          {dragging && (
            <div className="pointer-events-none absolute inset-3 z-40 flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-accent bg-panel/90">
              <FileArchive className="size-10 text-accent" />
              <p className="text-[16px] font-bold">Drop to add to your local library</p>
              <p className="text-[13px] text-muted">CBZ, CBR, ZIP, RAR, image folders or images</p>
            </div>
          )}
        </main>
      </div>
      <Toasts />
      {dropPaths && <ImportDialog paths={dropPaths} onClose={() => setDropPaths(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------

function Sidebar() {
  const collapsed = useSettings((s) => s.settings.sidebarCollapsed);
  const update = useSettings((s) => s.update);
  const libraryUpdate = useUi((s) => s.libraryUpdate);
  const activeDownloads = useUi((s) => s.activeDownloads);
  const { data: updates } = useQuery({ queryKey: ["updates"], queryFn: () => api.getUpdates(300) });
  const newCount = updates?.filter((u) => u.isNew).length ?? 0;

  const nav = [
    { to: "/", label: "Home", icon: House, end: true },
    { to: "/library", label: "Library", icon: LibraryBig, badge: newCount },
    { to: "/browse", label: "Browse", icon: Compass },
    { to: "/sources", label: "Sources", icon: Blocks },
    { to: "/downloads", label: "Downloads", icon: ArrowDownToLine, badge: activeDownloads },
    { to: "/history", label: "History", icon: HistoryIcon },
  ];

  return (
    <aside
      className={clsx(
        "flex shrink-0 flex-col transition-[width] duration-200 ease-out-quint",
        collapsed ? "w-[64px]" : "w-[216px]",
      )}
    >
      <div data-tauri-drag-region className="flex h-12 shrink-0 items-center gap-2.5 px-[17px]">
        <Seal />
        {!collapsed && (
          <span data-tauri-drag-region className="text-[18px] font-extrabold tracking-[-0.03em]">
            Yomu
          </span>
        )}
      </div>
      <nav className="mt-2 flex flex-col gap-0.5 px-2.5">
        {nav.map((n) => (
          <SideLink key={n.to} {...n} collapsed={collapsed} />
        ))}
      </nav>
      <div data-tauri-drag-region className="flex-1" />
      {libraryUpdate?.running && (
        <div className={clsx("mx-2.5 mb-2 rounded-lg bg-raised px-3 py-2.5", collapsed && "px-2")} title={libraryUpdate.title ?? undefined}>
          {collapsed ? (
            <Spinner className="mx-auto size-4" />
          ) : (
            <>
              <div className="flex items-center justify-between text-[12px] font-semibold">
                <span>Checking for chapters</span>
                <span className="tabular text-muted">
                  {libraryUpdate.current}/{libraryUpdate.total}
                </span>
              </div>
              <ProgressBar className="mt-2" value={libraryUpdate.total ? libraryUpdate.current / libraryUpdate.total : 0} />
            </>
          )}
        </div>
      )}
      <div className="flex flex-col gap-0.5 px-2.5 pb-3">
        <SideLink to="/settings" label="Settings" icon={Settings2} collapsed={collapsed} />
        <button
          onClick={() => update({ sidebarCollapsed: !collapsed })}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="flex h-9 items-center gap-3 rounded-lg px-[11px] text-[13.5px] font-semibold text-faint hover:bg-raised/70 hover:text-ink"
        >
          {collapsed ? <PanelLeftOpen className="size-[18px] shrink-0" /> : <PanelLeftClose className="size-[18px] shrink-0" />}
          {!collapsed && "Collapse"}
        </button>
      </div>
    </aside>
  );
}

/** Hanko-style seal with 読 ("to read"). */
export function Seal({ size = 30 }: { size?: number }) {
  return (
    <span
      data-tauri-drag-region
      aria-hidden
      className="flex shrink-0 items-center justify-center rounded-[7px] bg-accent font-bold text-accent-ink"
      style={{ width: size, height: size, fontSize: size * 0.62, fontFamily: '"Yu Mincho", "MS Mincho", serif' }}
    >
      読
    </span>
  );
}

function SideLink({
  to,
  label,
  icon: Icon,
  end,
  badge,
  collapsed,
}: {
  to: string;
  label: string;
  icon: typeof House;
  end?: boolean;
  badge?: number;
  collapsed: boolean;
}) {
  return (
    <NavLink
      to={to}
      end={end}
      title={collapsed ? label : undefined}
      className={({ isActive }) =>
        clsx(
          "relative flex h-9 items-center gap-3 rounded-lg px-[11px] text-[13.5px] font-semibold transition-colors duration-150",
          isActive ? "bg-raised text-ink" : "text-muted hover:bg-raised/60 hover:text-ink",
        )
      }
    >
      {({ isActive }) => (
        <>
          {isActive && <span className="absolute top-2 bottom-2 left-0 w-[3px] rounded-full bg-accent" />}
          <Icon className={clsx("size-[18px] shrink-0", isActive && "text-accent")} />
          {!collapsed && <span className="flex-1 truncate">{label}</span>}
          {!!badge && (
            <span
              className={clsx(
                "tabular rounded-full bg-accent px-1.5 text-[11px] leading-[18px] font-bold text-accent-ink",
                collapsed && "absolute top-0.5 right-0.5 min-w-[16px] px-1 text-center text-[10px] leading-[16px]",
              )}
            >
              {badge > 99 ? "99+" : badge}
            </span>
          )}
        </>
      )}
    </NavLink>
  );
}

// ---------------------------------------------------------------------------
// Title bar
// ---------------------------------------------------------------------------

function Titlebar() {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [maximized, setMaximized] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    appWindow.isMaximized().then(setMaximized);
    const un = appWindow.onResized(() => appWindow.isMaximized().then(setMaximized));
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey && e.key.toLowerCase() === "k") || (e.key === "/" && !isTyping(e))) {
        e.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
      if (e.altKey && e.key === "ArrowLeft") navigate(-1);
      if (e.altKey && e.key === "ArrowRight") navigate(1);
    };
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3) navigate(-1);
      if (e.button === 4) navigate(1);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouse);
    return () => {
      un.then((f) => f());
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mouseup", onMouse);
    };
  }, [navigate]);

  const submit = () => {
    const q = query.trim();
    if (!q) return;
    navigate(`/browse?q=${encodeURIComponent(q)}`);
    input.current?.blur();
  };

  return (
    <header data-tauri-drag-region className="flex h-12 shrink-0 items-center gap-1 pl-2">
      <button onClick={() => navigate(-1)} aria-label="Back" title="Back (Alt+Left)" className="flex size-8 items-center justify-center rounded-lg text-muted hover:bg-raised hover:text-ink">
        <ArrowLeft className="size-4" />
      </button>
      <button onClick={() => navigate(1)} aria-label="Forward" title="Forward (Alt+Right)" className="flex size-8 items-center justify-center rounded-lg text-muted hover:bg-raised hover:text-ink">
        <ArrowRight className="size-4" />
      </button>
      <div className="relative ml-2 w-full max-w-[440px]">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
        <input
          ref={input}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
            if (e.key === "Escape") {
              setQuery("");
              input.current?.blur();
            }
          }}
          placeholder="Search all sources"
          className="h-8 w-full rounded-lg border border-transparent bg-raised/70 pr-14 pl-9 text-[13px] text-ink placeholder:text-faint focus:border-accent focus:bg-sunken focus:outline-none"
        />
        <kbd className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 rounded border border-line px-1.5 text-[10.5px] font-semibold text-faint">
          Ctrl K
        </kbd>
      </div>
      <div data-tauri-drag-region className="h-full flex-1" />
      <div className="flex h-full">
        <WindowButton label="Minimize" onClick={() => appWindow.minimize()}>
          <Minus className="size-4" strokeWidth={1.5} />
        </WindowButton>
        <WindowButton label={maximized ? "Restore" : "Maximize"} onClick={() => appWindow.toggleMaximize()}>
          {maximized ? (
            <svg width="11" height="11" viewBox="0 0 11 11" fill="none" stroke="currentColor" strokeWidth="1.1">
              <rect x="0.5" y="2.5" width="8" height="8" rx="1" />
              <path d="M2.5 2.5V1.5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-1" />
            </svg>
          ) : (
            <Square className="size-[11px]" strokeWidth={1.5} />
          )}
        </WindowButton>
        <WindowButton label="Close" danger onClick={() => appWindow.close()}>
          <X className="size-[17px]" strokeWidth={1.4} />
        </WindowButton>
      </div>
    </header>
  );
}

function WindowButton({ label, onClick, danger, children }: { label: string; onClick: () => void; danger?: boolean; children: React.ReactNode }) {
  return (
    <button
      aria-label={label}
      title={label}
      onClick={onClick}
      className={clsx(
        "flex h-full w-[46px] items-center justify-center text-muted transition-colors duration-100",
        danger ? "hover:bg-[#c42b1c] hover:text-white" : "hover:bg-raised hover:text-ink",
      )}
    >
      {children}
    </button>
  );
}

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

function Toasts() {
  const toasts = useUi((s) => s.toasts);
  const dismiss = useUi((s) => s.dismissToast);
  return (
    <div className="pointer-events-none fixed right-5 bottom-5 z-[70] flex w-[360px] flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={clsx(
            "animate-rise pointer-events-auto flex items-start gap-3 rounded-xl border bg-raised px-4 py-3 text-[13px] shadow-float",
            t.tone === "error" ? "border-red-500/40" : "border-line",
          )}
        >
          <span className={clsx("mt-1.5 size-2 shrink-0 rounded-full", t.tone === "error" ? "bg-red-400" : t.tone === "success" ? "bg-accent" : "bg-faint")} />
          <p className="selectable flex-1 leading-snug">{t.message}</p>
          {t.action && (
            <button
              className="shrink-0 font-semibold text-accent hover:underline"
              onClick={() => {
                t.action!.run();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button aria-label="Dismiss" className="shrink-0 text-faint hover:text-ink" onClick={() => dismiss(t.id)}>
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Global behaviour
// ---------------------------------------------------------------------------

/** Remember scroll positions per history entry and restore them on back/forward. */
function useScrollRestoration(el: HTMLElement | null) {
  const location = useLocation();
  const navType = useNavigationType();
  const positions = useRef(new Map<string, number>());
  const current = useRef(location.key);

  useEffect(() => {
    if (!el) return;
    const onScroll = () => positions.current.set(current.current, el.scrollTop);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [el]);

  useEffect(() => {
    current.current = location.key;
    if (!el) return;
    const target = navType === "POP" ? positions.current.get(location.key) ?? 0 : 0;
    el.scrollTop = target;
    if (target === 0) return;
    // Content may still be loading: keep trying briefly until it is tall enough.
    let tries = 0;
    const id = setInterval(() => {
      tries++;
      if (el.scrollHeight - el.clientHeight >= target || tries > 25) {
        el.scrollTop = target;
        clearInterval(id);
      }
    }, 40);
    return () => clearInterval(id);
  }, [location.key, navType, el]);
}

function useAppEvents() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const setLibraryUpdate = useUi((s) => s.setLibraryUpdate);
  const setActiveDownloads = useUi((s) => s.setActiveDownloads);

  useEffect(() => {
    const refreshActive = () =>
      api
        .getDownloads()
        .then((rows) => {
          qc.setQueryData(["downloads"], rows);
          setActiveDownloads(rows.filter((r) => r.status === "queued" || r.status === "downloading").length);
        })
        .catch(() => {});
    refreshActive();

    let timer: ReturnType<typeof setTimeout> | undefined;
    const unDl = listen<DownloadEvent>("download-progress", (e) => {
      const ev = e.payload;
      // Patch the chapter list of the affected manga in place for live progress.
      qc.setQueryData(["chapters", ev.mangaId], (old: unknown) => {
        if (!Array.isArray(old)) return old;
        return old.map((c) =>
          c.id === ev.chapterId
            ? {
                ...c,
                downloadStatus: ev.status === "cancelled" ? null : ev.status,
                downloadProgress: ev.progress,
                downloadTotal: ev.total,
              }
            : c,
        );
      });
      if (ev.status !== "downloading" || ev.progress === ev.total) {
        clearTimeout(timer);
        timer = setTimeout(() => {
          refreshActive();
          qc.invalidateQueries({ queryKey: ["library"] });
        }, 250);
      } else {
        qc.setQueryData(["downloads"], (old: unknown) =>
          Array.isArray(old)
            ? old.map((r) => (r.chapterId === ev.chapterId ? { ...r, status: ev.status, progress: ev.progress, total: ev.total } : r))
            : old,
        );
      }
      if (ev.status === "error" && ev.error) toast.error(`Download failed: ${ev.error}`);
    });

    const unLib = listen<LibraryUpdateEvent>("library-update", (e) => {
      const ev = e.payload;
      setLibraryUpdate(ev.running ? ev : null);
      if (!ev.running) {
        qc.invalidateQueries({ queryKey: ["library"] });
        qc.invalidateQueries({ queryKey: ["updates"] });
        qc.invalidateQueries({ queryKey: ["overview"] });
        qc.invalidateQueries({ queryKey: ["chapters"] });
        qc.invalidateQueries({ queryKey: ["update-status"] });
        if (ev.newChapters > 0) {
          const who = ev.updatedTitles.slice(0, 2).join(", ") + (ev.updatedTitles.length > 2 ? ` and ${ev.updatedTitles.length - 2} more` : "");
          toast.success(`${ev.newChapters} new chapter${ev.newChapters === 1 ? "" : "s"} in ${who}`, {
            label: "Show",
            run: () => navigate("/history?tab=updates"),
          });
        } else if (ev.errors.length) {
          toast.error(`Library update finished with ${ev.errors.length} error${ev.errors.length === 1 ? "" : "s"}: ${ev.errors[0]}`);
        } else if (ev.total > 0) {
          toast.info("Library is up to date");
        }
      }
    });

    api.libraryUpdateStatus().then((s) => {
      if (s.running) setLibraryUpdate({ running: true, current: 0, total: 0, title: null, newChapters: 0, updatedTitles: [], errors: [] });
    });

    return () => {
      clearTimeout(timer);
      unDl.then((f) => f());
      unLib.then((f) => f());
    };
  }, [qc, navigate, setLibraryUpdate, setActiveDownloads]);
}
