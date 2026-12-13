import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open } from "@tauri-apps/plugin-dialog";
import clsx from "clsx";
import {
  ArrowDownWideNarrow,
  Check,
  CheckCheck,
  Compass,
  FolderInput,
  FolderPlus,
  LibraryBig,
  ListFilter,
  RefreshCw,
  Settings2,
  SquareCheckBig,
  Tags,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ManageCategoriesDialog, SetCategoriesDialog } from "../components/CategoryDialogs";
import { ImportDialog } from "../components/ImportDialog";
import { CardSkeleton, MangaCard } from "../components/MangaCard";
import { VirtualGrid } from "../components/VirtualGrid";
import { Button, ConfirmDialog, EmptyState, IconButton, Menu, PageHeader, SearchInput } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { coverUrl } from "../lib/images";
import type { AppSettings, LibraryItem } from "../lib/types";
import { useSettings } from "../stores/settings";
import { toast, useUi } from "../stores/ui";

const SORTS: { value: AppSettings["librarySort"]; label: string }[] = [
  { value: "lastRead", label: "Last read" },
  { value: "latestUpload", label: "Latest chapter" },
  { value: "unread", label: "Unread count" },
  { value: "added", label: "Date added" },
  { value: "title", label: "Title" },
];

const FILTERS: { value: AppSettings["libraryFilter"]; label: string }[] = [
  { value: "all", label: "All series" },
  { value: "unread", label: "With unread chapters" },
  { value: "downloaded", label: "With downloads" },
  { value: "ongoing", label: "Ongoing" },
  { value: "completed", label: "Completed" },
];

export default function Library() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { settings, update } = useSettings();
  const updating = useUi((s) => !!s.libraryUpdate?.running);
  const { data: items, isLoading } = useQuery({ queryKey: ["library"], queryFn: api.getLibrary });
  const { data: cats = [] } = useQuery({ queryKey: ["categories"], queryFn: api.listCategories });
  const [search, setSearch] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [manageCats, setManageCats] = useState(false);
  const [catTarget, setCatTarget] = useState<number[] | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [importPaths, setImportPaths] = useState<string[] | null>(null);

  const catParam = params.get("cat");
  const activeCat = catParam ? Number(catParam) : null;

  const visible = useMemo(() => {
    let list = items ?? [];
    if (activeCat !== null) list = list.filter((m) => m.categories.includes(activeCat));
    const q = search.trim().toLowerCase();
    if (q) list = list.filter((m) => m.title.toLowerCase().includes(q) || m.authors.some((a) => a.toLowerCase().includes(q)));
    switch (settings.libraryFilter) {
      case "unread":
        list = list.filter((m) => m.unread > 0);
        break;
      case "downloaded":
        list = list.filter((m) => m.downloaded > 0);
        break;
      case "ongoing":
        list = list.filter((m) => m.status === "ongoing");
        break;
      case "completed":
        list = list.filter((m) => m.status === "completed");
        break;
    }
    const dir = settings.librarySortDesc ? -1 : 1;
    const key = (m: LibraryItem): number | string => {
      switch (settings.librarySort) {
        case "title":
          return m.title.toLowerCase();
        case "lastRead":
          return m.lastReadAt ?? 0;
        case "added":
          return m.addedAt ?? 0;
        case "unread":
          return m.unread;
        case "latestUpload":
          return m.latestUpload ?? 0;
      }
    };
    return [...list].sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      const c = typeof ka === "string" ? ka.localeCompare(kb as string) : (ka as number) - (kb as number);
      return c * dir || a.title.localeCompare(b.title);
    });
  }, [items, activeCat, search, settings.libraryFilter, settings.librarySort, settings.librarySortDesc]);

  const toggle = useCallback((id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const endSelection = () => {
    setSelecting(false);
    setSelected(new Set());
  };

  const runUpdate = async () => {
    try {
      await api.updateLibrary(activeCat);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const pick = async (directory: boolean) => {
    const picked = await open(
      directory
        ? { directory: true, multiple: true, title: "Choose folders of images" }
        : {
            multiple: true,
            title: "Choose comic archives",
            filters: [{ name: "Comic archives", extensions: ["cbz", "cbr", "zip", "rar"] }],
          },
    );
    if (picked && picked.length) setImportPaths(picked);
  };

  const markSelected = async (read: boolean) => {
    try {
      const ids = [...selected];
      const chapters = await Promise.all(ids.map((id) => api.getChapters(id)));
      await api.markChaptersRead(chapters.flat().map((c) => c.id), read);
      qc.invalidateQueries({ queryKey: ["library"] });
      qc.invalidateQueries({ queryKey: ["chapters"] });
      toast.success(`Marked ${ids.length} series as ${read ? "read" : "unread"}`);
      endSelection();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const removeSelected = async () => {
    const ids = [...selected];
    await Promise.all(ids.map((id) => api.setInLibrary(id, false)));
    qc.invalidateQueries({ queryKey: ["library"] });
    toast.info(`Removed ${ids.length} series from your library`);
    endSelection();
  };

  const total = items?.length ?? 0;
  const sortLabel = SORTS.find((s) => s.value === settings.librarySort)?.label;

  return (
    <div className="pb-24">
      <PageHeader
        title="Library"
        subtitle={total > 0 ? `${total} series${visible.length !== total ? `, ${visible.length} shown` : ""}` : undefined}
        actions={
          <>
            <SearchInput value={search} onChange={setSearch} placeholder="Filter by title or author" className="w-60" />
            <Menu
              label="Sort and filter"
              trigger={(p) => (
                <IconButton label={`Sort: ${sortLabel}`} {...p} active={settings.libraryFilter !== "all"}>
                  <ListFilter className="size-[18px]" />
                </IconButton>
              )}
              items={[
                ...SORTS.map((s) => ({
                  label: `Sort by ${s.label.toLowerCase()}`,
                  checked: settings.librarySort === s.value,
                  onSelect: () => update({ librarySort: s.value }),
                })),
                {
                  label: settings.librarySortDesc ? "Descending" : "Ascending",
                  icon: <ArrowDownWideNarrow className={clsx("size-4", !settings.librarySortDesc && "rotate-180")} />,
                  onSelect: () => update({ librarySortDesc: !settings.librarySortDesc }),
                },
                "divider",
                ...FILTERS.map((f) => ({
                  label: f.label,
                  checked: settings.libraryFilter === f.value,
                  onSelect: () => update({ libraryFilter: f.value }),
                })),
              ]}
            />
            <IconButton label={selecting ? "Stop selecting" : "Select series"} active={selecting} onClick={() => (selecting ? endSelection() : setSelecting(true))}>
              <SquareCheckBig className="size-[18px]" />
            </IconButton>
            <Menu
              label="Import"
              trigger={(p) => (
                <IconButton label="Import local files" {...p}>
                  <FolderInput className="size-[18px]" />
                </IconButton>
              )}
              items={[
                { label: "Import archives (CBZ, CBR, ZIP)", icon: <FolderInput className="size-4" />, onSelect: () => pick(false) },
                { label: "Import image folders", icon: <FolderPlus className="size-4" />, onSelect: () => pick(true) },
                "divider",
                { label: "Open local library folder", icon: <LibraryBig className="size-4" />, onSelect: () => api.openFolder("local") },
              ]}
            />
            <Button variant="primary" icon={<RefreshCw className={clsx("size-4", updating && "animate-spin")} />} disabled={updating} onClick={runUpdate}>
              {updating ? "Checking" : "Check for chapters"}
            </Button>
          </>
        }
      >
        {(cats.length > 0 || total > 0) && (
          <div className="mt-5 flex items-center gap-1 shelf overflow-x-auto overflow-y-hidden border-b border-line">
            <CatTab active={activeCat === null} onClick={() => setParams({}, { replace: true })} label="All" count={total} />
            {cats.map((c) => (
              <CatTab key={c.id} active={activeCat === c.id} onClick={() => setParams({ cat: String(c.id) }, { replace: true })} label={c.name} count={c.count} />
            ))}
            <button
              onClick={() => setManageCats(true)}
              title="Edit categories"
              className="ml-1 flex h-9 shrink-0 items-center gap-1.5 px-2 text-[13px] font-semibold text-faint hover:text-ink"
            >
              <Settings2 className="size-4" /> {cats.length === 0 && "Add categories"}
            </button>
          </div>
        )}
      </PageHeader>

      <div className="px-8">
        {isLoading ? (
          <div className="grid gap-5" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${settings.cardSize}px, 1fr))` }}>
            {Array.from({ length: 12 }, (_, i) => (
              <CardSkeleton key={i} />
            ))}
          </div>
        ) : total === 0 ? (
          <EmptyState
            icon={<LibraryBig className="size-12" strokeWidth={1.25} />}
            title="Your library is empty"
            actions={
              <>
                <Button variant="primary" icon={<Compass className="size-4" />} onClick={() => navigate("/browse")}>
                  Browse sources
                </Button>
                <Button icon={<FolderInput className="size-4" />} onClick={() => pick(false)}>
                  Import files
                </Button>
              </>
            }
          >
            Add series from a source and they'll appear here with their unread counts. You can also drop CBZ or CBR files anywhere on this window.
          </EmptyState>
        ) : visible.length === 0 ? (
          <EmptyState title="Nothing matches">
            {search ? `No series match "${search}".` : "No series match this filter."}
          </EmptyState>
        ) : (
          <VirtualGrid
            items={visible}
            getKey={(m) => m.id}
            minItemWidth={settings.cardSize}
            renderItem={(m) => (
              <MangaCard
                to={selecting ? undefined : `/manga/${m.id}`}
                onClick={selecting ? () => toggle(m.id) : undefined}
                title={m.title}
                cover={coverUrl(m.sourceId, m.coverUrl, 360)}
                unread={settings.libraryShowUnread ? m.unread : 0}
                newCount={m.newCount}
                downloaded={settings.libraryShowDownloaded ? m.downloaded : 0}
                selected={selected.has(m.id)}
                overlay={
                  selecting && (
                    <span
                      className={clsx(
                        "absolute top-2 left-2 flex size-6 items-center justify-center rounded-full border-2 shadow",
                        selected.has(m.id) ? "border-accent bg-accent text-accent-ink" : "border-white/80 bg-black/30",
                      )}
                    >
                      {selected.has(m.id) && <Check className="size-4" strokeWidth={3} />}
                    </span>
                  )
                }
              />
            )}
          />
        )}
      </div>

      {selecting && (
        <div className="animate-rise fixed bottom-6 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-2xl border border-line bg-raised p-1.5 pl-4 shadow-float">
          <span className="tabular mr-2 text-[13px] font-semibold">{selected.size} selected</span>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set(visible.map((m) => m.id)))}>
            Select all
          </Button>
          <Button size="sm" variant="ghost" icon={<Tags className="size-4" />} disabled={!selected.size} onClick={() => setCatTarget([...selected])}>
            Categories
          </Button>
          <Button size="sm" variant="ghost" icon={<CheckCheck className="size-4" />} disabled={!selected.size} onClick={() => markSelected(true)}>
            Mark read
          </Button>
          <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} disabled={!selected.size} onClick={() => setConfirmRemove(true)}>
            Remove
          </Button>
          <IconButton label="Stop selecting" size="sm" onClick={endSelection}>
            <X className="size-4" />
          </IconButton>
        </div>
      )}

      <ManageCategoriesDialog open={manageCats} onClose={() => setManageCats(false)} />
      {catTarget && (
        <SetCategoriesDialog
          mangaIds={catTarget}
          initial={catTarget.length === 1 ? items?.find((m) => m.id === catTarget[0])?.categories ?? [] : []}
          onClose={() => setCatTarget(null)}
          onDone={endSelection}
        />
      )}
      <ConfirmDialog
        open={confirmRemove}
        title={`Remove ${selected.size} series from your library?`}
        message="Reading history and downloads are kept."
        confirmLabel="Remove"
        danger
        onConfirm={removeSelected}
        onClose={() => setConfirmRemove(false)}
      />
      {importPaths && <ImportDialog paths={importPaths} onClose={() => setImportPaths(null)} />}
    </div>
  );
}

function CatTab({ active, onClick, label, count }: { active: boolean; onClick: () => void; label: string; count: number }) {
  return (
    <button
      onClick={onClick}
      className={clsx(
        "relative flex h-10 shrink-0 items-center gap-2 px-3 text-[13.5px] font-semibold transition-colors",
        active ? "text-ink" : "text-muted hover:text-ink",
      )}
    >
      {label}
      <span className="tabular text-[12px] text-faint">{count}</span>
      {active && <span className="absolute inset-x-2 -bottom-px h-[2px] rounded-full bg-accent" />}
    </button>
  );
}
