import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { AlertCircle, ArrowDownToLine, CircleCheck, Clock, FolderOpen, Pause, Play, RotateCw, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CoverImage } from "../components/MangaCard";
import { Button, ConfirmDialog, EmptyState, IconButton, PageHeader, ProgressBar, Segmented, Skeleton } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { bytes, relativeTime } from "../lib/format";
import { coverUrl } from "../lib/images";
import type { DownloadRow } from "../lib/types";
import { toast } from "../stores/ui";

export default function Downloads() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: rows = [], isLoading } = useQuery({ queryKey: ["downloads"], queryFn: api.getDownloads, refetchInterval: (q) => (q.state.data?.some((r) => r.status === "downloading" || r.status === "queued") ? 4000 : false) });
  const { data: paused = false } = useQuery({ queryKey: ["downloads-paused"], queryFn: api.downloadsPaused });
  const { data: storage } = useQuery({ queryKey: ["storage"], queryFn: api.storageInfo });
  const [tab, setTab] = useState<"queue" | "done">("queue");
  const [confirmClear, setConfirmClear] = useState(false);

  const queue = useMemo(() => rows.filter((r) => r.status !== "done"), [rows]);
  const done = useMemo(() => rows.filter((r) => r.status === "done"), [rows]);
  const failed = queue.filter((r) => r.status === "error");

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["downloads"] });
    qc.invalidateQueries({ queryKey: ["chapters"] });
    qc.invalidateQueries({ queryKey: ["storage"] });
    qc.invalidateQueries({ queryKey: ["library"] });
  };
  const run = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      toast.error(errorMessage(e));
    }
    refresh();
  };
  const togglePause = async () => {
    await api.setDownloadsPaused(!paused);
    qc.setQueryData(["downloads-paused"], !paused);
  };

  // Group finished downloads by series.
  const groups = useMemo(() => {
    const map = new Map<number, DownloadRow[]>();
    for (const r of done) map.set(r.mangaId, [...(map.get(r.mangaId) ?? []), r]);
    return [...map.values()];
  }, [done]);

  return (
    <div className="pb-16">
      <PageHeader
        title="Downloads"
        subtitle={storage ? `${bytes(storage.downloadsBytes)} saved for offline reading` : "Chapters saved for offline reading"}
        actions={
          <>
            <Segmented
              value={tab}
              onChange={setTab}
              options={[
                { value: "queue", label: `Queue ${queue.length}` },
                { value: "done", label: `Downloaded ${done.length}` },
              ]}
            />
            <IconButton label="Open downloads folder" onClick={() => api.openFolder("downloads")}>
              <FolderOpen className="size-[18px]" />
            </IconButton>
          </>
        }
      />

      <div className="px-8">
        {isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="h-[68px]" />
            ))}
          </div>
        ) : tab === "queue" ? (
          queue.length === 0 ? (
            <EmptyState icon={<ArrowDownToLine className="size-9" />} title="Nothing in the queue">
              Download chapters from a series page to read them without a connection. Only sources that allow it offer downloads.
            </EmptyState>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <Button variant={paused ? "primary" : "secondary"} icon={paused ? <Play className="size-4" /> : <Pause className="size-4" />} onClick={togglePause}>
                  {paused ? "Resume downloads" : "Pause downloads"}
                </Button>
                {failed.length > 0 && (
                  <Button icon={<RotateCw className="size-4" />} onClick={() => run(api.retryDownloads(failed.map((r) => r.chapterId)))}>
                    Retry {failed.length} failed
                  </Button>
                )}
                <Button variant="ghost" icon={<X className="size-4" />} onClick={() => setConfirmClear(true)}>
                  Cancel all
                </Button>
                {paused && <span className="text-[13px] text-muted">Paused. Pages already saved are kept.</span>}
              </div>
              <ul className="space-y-1.5">
                {queue.map((r) => (
                  <QueueRow
                    key={r.id}
                    r={r}
                    paused={paused}
                    onCancel={() => run(api.deleteDownloads([r.chapterId]))}
                    onRetry={() => run(api.retryDownloads([r.chapterId]))}
                    onOpen={() => navigate(`/manga/${r.mangaId}`)}
                  />
                ))}
              </ul>
            </>
          )
        ) : groups.length === 0 ? (
          <EmptyState icon={<CircleCheck className="size-9" />} title="No downloaded chapters">
            Finished downloads appear here, grouped by series.
          </EmptyState>
        ) : (
          <div className="space-y-6">
            {groups.map((g) => (
              <section key={g[0].mangaId} className="flex gap-4">
                <button onClick={() => navigate(`/manga/${g[0].mangaId}`)} className="shrink-0">
                  <CoverImage src={coverUrl(g[0].sourceId, g[0].coverUrl, 160)} alt={g[0].mangaTitle} className="h-[96px] w-16 rounded-md" />
                </button>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-3">
                    <button onClick={() => navigate(`/manga/${g[0].mangaId}`)} className="truncate text-[15px] font-bold hover:underline">
                      {g[0].mangaTitle}
                    </button>
                    <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => run(api.deleteDownloads(g.map((r) => r.chapterId)))}>
                      Delete all {g.length}
                    </Button>
                  </div>
                  <ul className="mt-1 divide-y divide-line">
                    {g.map((r) => (
                      <li key={r.id} className="group flex items-center gap-3 py-1.5">
                        <button onClick={() => navigate(`/read/${r.chapterId}`)} className="min-w-0 flex-1 truncate text-left text-[13.5px] hover:text-accent">
                          {r.chapterName}
                        </button>
                        <span className="tabular shrink-0 text-[12px] text-faint">
                          {r.total} pages, {relativeTime(r.completedAt)}
                        </span>
                        <IconButton size="sm" label="Delete download" className="opacity-0 group-hover:opacity-100" onClick={() => run(api.deleteDownloads([r.chapterId]))}>
                          <Trash2 className="size-4" />
                        </IconButton>
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
            ))}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        title="Cancel every download?"
        message="Queued and unfinished chapters are removed from the queue. Finished downloads stay."
        confirmLabel="Cancel downloads"
        danger
        onConfirm={() => run(api.deleteDownloads(queue.map((r) => r.chapterId)))}
      />
    </div>
  );
}

function QueueRow({ r, paused, onCancel, onRetry, onOpen }: { r: DownloadRow; paused: boolean; onCancel: () => void; onRetry: () => void; onOpen: () => void }) {
  const pct = r.total ? r.progress / r.total : 0;
  const status =
    r.status === "error"
      ? r.error ?? "Failed"
      : r.status === "downloading"
        ? r.total
          ? `${r.progress} of ${r.total} pages`
          : "Fetching page list"
        : paused || r.status === "paused"
          ? r.progress
            ? `Paused at ${r.progress} of ${r.total} pages`
            : "Paused"
          : "Waiting";
  return (
    <li className="flex items-center gap-3 rounded-xl border border-line bg-raised px-3 py-2.5">
      <button onClick={onOpen} className="shrink-0">
        <CoverImage src={coverUrl(r.sourceId, r.coverUrl, 120)} alt={r.mangaTitle} className="h-[48px] w-8 rounded" />
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="truncate text-[13.5px] font-semibold">{r.chapterName}</span>
          <span className="truncate text-[12px] text-faint">{r.mangaTitle}</span>
        </div>
        <div className="mt-1.5 flex items-center gap-3">
          {r.status === "downloading" ? <ProgressBar value={pct} className="max-w-[320px] flex-1" /> : null}
          <span className={clsx("flex items-center gap-1 truncate text-[12px]", r.status === "error" ? "text-red-400" : "text-muted")}>
            {r.status === "error" && <AlertCircle className="size-3.5 shrink-0" />}
            {r.status === "queued" && !paused && <Clock className="size-3.5 shrink-0" />}
            {status}
          </span>
        </div>
      </div>
      {r.status === "error" && (
        <IconButton size="sm" label="Retry" onClick={onRetry}>
          <RotateCw className="size-4" />
        </IconButton>
      )}
      <IconButton size="sm" label="Cancel download" onClick={onCancel}>
        <X className="size-4" />
      </IconButton>
    </li>
  );
}
