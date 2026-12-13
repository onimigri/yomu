import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, History as HistoryIcon, Play, RefreshCw, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { CoverImage } from "../components/MangaCard";
import { Button, ConfirmDialog, EmptyState, IconButton, PageHeader, SearchInput, Segmented, Skeleton } from "../components/ui";
import { useDebounced } from "../hooks/useScroll";
import { api } from "../lib/api";
import { clockTime, dayLabel, relativeTime } from "../lib/format";
import { coverUrl } from "../lib/images";
import type { HistoryEntry, UpdateEntry } from "../lib/types";
import { useUi } from "../stores/ui";

const PAGE = 60;

function groupByDay<T>(items: T[], at: (t: T) => number): [string, T[]][] {
  const out: [string, T[]][] = [];
  for (const it of items) {
    const label = dayLabel(at(it));
    const last = out[out.length - 1];
    if (last && last[0] === label) last[1].push(it);
    else out.push([label, [it]]);
  }
  return out;
}

export default function History() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "updates" ? "updates" : "history";
  return (
    <div className="pb-16">
      <PageHeader
        title={tab === "updates" ? "Updates" : "History"}
        subtitle={tab === "updates" ? "New chapters found in your library" : "Everything you've opened, newest first"}
        actions={
          <Segmented
            value={tab}
            onChange={(t) => setParams(t === "updates" ? { tab: "updates" } : {}, { replace: true })}
            options={[
              { value: "history", label: "Recently read" },
              { value: "updates", label: "Updates" },
            ]}
          />
        }
      />
      {tab === "updates" ? <Updates /> : <ReadHistory />}
    </div>
  );
}

function ReadHistory() {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const query = useDebounced(q.trim(), 250);
  const [confirm, setConfirm] = useState(false);
  const h = useInfiniteQuery({
    queryKey: ["history", query],
    queryFn: ({ pageParam }) => api.getHistory(PAGE, pageParam, query || undefined),
    initialPageParam: 0,
    getNextPageParam: (last, all) => (last.length < PAGE ? undefined : all.length * PAGE),
  });
  const items = useMemo(() => h.data?.pages.flat() ?? [], [h.data]);
  const groups = useMemo(() => groupByDay(items, (e) => e.readAt), [items]);

  const remove = async (mangaId: number) => {
    await api.removeHistory(mangaId);
    qc.invalidateQueries({ queryKey: ["history"] });
    qc.invalidateQueries({ queryKey: ["continue"] });
  };
  const clear = async () => {
    await api.clearHistory();
    qc.invalidateQueries({ queryKey: ["history"] });
    qc.invalidateQueries({ queryKey: ["continue"] });
  };

  return (
    <div className="px-8">
      <div className="mb-4 flex items-center gap-2">
        <SearchInput value={q} onChange={setQ} placeholder="Search history" className="w-72" />
        <div className="flex-1" />
        {items.length > 0 && (
          <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setConfirm(true)}>
            Clear history
          </Button>
        )}
      </div>
      {h.isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-[72px]" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyState icon={<HistoryIcon className="size-9" />} title={query ? "Nothing matches that search" : "No reading history yet"}>
          {!query && "Chapters you open show up here so you can pick up where you left off."}
        </EmptyState>
      ) : (
        <div className="max-w-4xl">
          {groups.map(([label, entries]) => (
            <section key={label} className="mb-6">
              <h2 className="mb-1 text-[13px] font-semibold text-muted">{label}</h2>
              <ul>
                {entries.map((e) => (
                  <HistoryRow key={e.chapterId} e={e} onRemove={() => remove(e.mangaId)} />
                ))}
              </ul>
            </section>
          ))}
          {h.hasNextPage && (
            <div className="flex justify-center">
              <Button loading={h.isFetchingNextPage} onClick={() => h.fetchNextPage()}>
                Show older
              </Button>
            </div>
          )}
        </div>
      )}
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Clear all history?"
        message="Reading progress inside chapters is kept. Only the history list and the Continue reading shelf are cleared."
        confirmLabel="Clear history"
        danger
        onConfirm={clear}
      />
    </div>
  );
}

function HistoryRow({ e, onRemove }: { e: HistoryEntry; onRemove: () => void }) {
  const navigate = useNavigate();
  const progress = e.chapterRead ? "Finished" : e.pageCount ? `Page ${e.page + 1} of ${e.pageCount}` : "";
  return (
    <li className="group flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-raised">
      <button onClick={() => navigate(`/manga/${e.mangaId}`)} className="shrink-0">
        <CoverImage src={coverUrl(e.sourceId, e.coverUrl, 120)} alt={e.mangaTitle} className="h-[60px] w-10 rounded" />
      </button>
      <button onClick={() => navigate(`/read/${e.chapterId}`)} className="min-w-0 flex-1 text-left">
        <span className="block truncate text-[14px] font-semibold">{e.mangaTitle}</span>
        <span className="block truncate text-[12.5px] text-muted">
          {e.chapterName}
          {progress && <span className="ml-2 text-faint">{progress}</span>}
        </span>
      </button>
      <span className="tabular shrink-0 text-[12px] text-faint">{clockTime(e.readAt)}</span>
      <div className="flex shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
        <IconButton size="sm" label={e.chapterRead ? "Read again" : "Resume"} onClick={() => navigate(`/read/${e.chapterId}`)}>
          <Play className="size-4" />
        </IconButton>
        <IconButton size="sm" label="Remove this series from history" onClick={onRemove}>
          <Trash2 className="size-4" />
        </IconButton>
      </div>
    </li>
  );
}

function Updates() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const running = useUi((s) => s.libraryUpdate?.running ?? false);
  const { data: updates = [], isLoading } = useQuery({ queryKey: ["updates"], queryFn: () => api.getUpdates(300) });
  const { data: status } = useQuery({ queryKey: ["update-status"], queryFn: api.libraryUpdateStatus });
  const groups = useMemo(() => groupByDay(updates, (u) => u.fetchedAt), [updates]);
  const newCount = updates.filter((u) => u.isNew).length;

  const clearNew = async () => {
    await api.clearNewChapters(null);
    qc.invalidateQueries({ queryKey: ["updates"] });
    qc.invalidateQueries({ queryKey: ["library"] });
  };

  return (
    <div className="px-8">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button variant="primary" icon={<RefreshCw className={running ? "size-4 animate-spin" : "size-4"} />} disabled={running} onClick={() => api.updateLibrary()}>
          {running ? "Checking for new chapters" : "Check for new chapters"}
        </Button>
        {newCount > 0 && (
          <Button variant="ghost" onClick={clearNew}>
            Mark {newCount} as seen
          </Button>
        )}
        <span className="text-[12.5px] text-faint">
          {status?.lastUpdate ? `Last checked ${relativeTime(status.lastUpdate)}` : "Not checked yet"}
        </span>
      </div>
      {isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-[64px]" />
          ))}
        </div>
      ) : updates.length === 0 ? (
        <EmptyState icon={<BellRing className="size-9" />} title="No new chapters yet" actions={<Button onClick={() => navigate("/library")}>Open library</Button>}>
          When a series in your library gets a new chapter it appears here. Yomu checks automatically on the schedule set in Settings.
        </EmptyState>
      ) : (
        <div className="max-w-4xl">
          {groups.map(([label, list]) => (
            <section key={label} className="mb-6">
              <h2 className="mb-1 text-[13px] font-semibold text-muted">{label}</h2>
              <ul>
                {list.map((u) => (
                  <UpdateItem key={u.chapterId} u={u} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function UpdateItem({ u }: { u: UpdateEntry }) {
  const navigate = useNavigate();
  return (
    <li className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-raised">
      <button onClick={() => navigate(`/manga/${u.mangaId}`)} className="shrink-0">
        <CoverImage src={coverUrl(u.sourceId, u.coverUrl, 120)} alt={u.mangaTitle} className="h-[54px] w-9 rounded" />
      </button>
      <button onClick={() => navigate(`/read/${u.chapterId}`)} className="min-w-0 flex-1 text-left">
        <span className="block truncate text-[14px] font-semibold">{u.mangaTitle}</span>
        <span className={u.read ? "block truncate text-[12.5px] text-faint" : "block truncate text-[12.5px] text-muted"}>
          {u.chapterName}
          {u.scanlator && <span className="ml-2 text-faint">{u.scanlator}</span>}
        </span>
      </button>
      {u.isNew && !u.read && <span className="shrink-0 rounded-full bg-accent/15 px-2 py-0.5 text-[11.5px] font-bold text-accent">New</span>}
      {u.read && <span className="shrink-0 text-[12px] text-faint">Read</span>}
      <span className="tabular w-14 shrink-0 text-right text-[12px] text-faint">{clockTime(u.fetchedAt)}</span>
    </li>
  );
}
