import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, errorMessage } from "../lib/api";
import { coverUrl } from "../lib/images";
import type { BrowseItem, Manga } from "../lib/types";
import { toast } from "../stores/ui";
import { CoverImage } from "./MangaCard";
import { Button, Checkbox, Modal, SearchInput, Spinner } from "./ui";

/**
 * Switch a series to another source (or another entry on the same source).
 * Library membership, categories and read chapters carry over.
 */
export function MigrateDialog({ manga, onClose }: { manga: Manga; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [query, setQuery] = useState(manga.title);
  const [submitted, setSubmitted] = useState(manga.title);
  const [target, setTarget] = useState<BrowseItem | null>(null);
  const [keepOld, setKeepOld] = useState(false);
  const [busy, setBusy] = useState(false);
  const { data: sources = [] } = useQuery({ queryKey: ["sources"], queryFn: api.listSources });
  const searchable = sources.filter((s) => s.enabled && s.kind !== "metadata" && s.supportsSearch);

  const run = async () => {
    if (!target) return;
    setBusy(true);
    try {
      const newId = await api.migrateManga(manga.id, target.sourceId, target.key, keepOld);
      qc.invalidateQueries({ queryKey: ["library"] });
      qc.invalidateQueries({ queryKey: ["manga"] });
      toast.success(`Moved ${manga.title} to ${sources.find((s) => s.id === target.sourceId)?.name ?? target.sourceId}`);
      onClose();
      navigate(`/manga/${newId}`, { replace: true });
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Switch source"
      width={720}
      footer={
        <>
          <div className="mr-auto">
            <Checkbox checked={keepOld} onChange={setKeepOld} label="Keep the current entry in the library too" />
          </div>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!target} loading={busy} onClick={run}>
            Switch to this entry
          </Button>
        </>
      }
    >
      <p className="text-[13px] text-muted">
        Pick the same series on another source. Library categories and chapters you've read (matched by chapter number) move with it.
      </p>
      <SearchInput value={query} onChange={setQuery} onSubmit={(v) => setSubmitted(v.trim())} className="mt-4" placeholder="Search by title" />
      {searchable.map((s) => (
        <Results key={s.id} sourceId={s.id} sourceName={s.name} query={submitted} current={manga} selected={target} onSelect={setTarget} />
      ))}
    </Modal>
  );
}

function Results({
  sourceId,
  sourceName,
  query,
  current,
  selected,
  onSelect,
}: {
  sourceId: string;
  sourceName: string;
  query: string;
  current: Manga;
  selected: BrowseItem | null;
  onSelect: (b: BrowseItem) => void;
}) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["search", sourceId, query],
    queryFn: () => api.browse(sourceId, "search", 1, query),
    enabled: !!query,
  });
  const items = (data?.items ?? []).filter((i) => i.id !== current.id);
  return (
    <div className="mt-5">
      <h3 className="mb-2 text-[12.5px] font-semibold text-muted">{sourceName}</h3>
      {isLoading && <Spinner />}
      {error && <p className="text-[13px] text-red-400">{errorMessage(error)}</p>}
      {data && items.length === 0 && <p className="text-[13px] text-faint">No other matches.</p>}
      <div className="shelf flex gap-3 overflow-x-auto pb-1">
        {items.slice(0, 12).map((i) => (
          <button
            key={i.id}
            onClick={() => onSelect(i)}
            className={clsx("w-[104px] shrink-0 rounded-md p-1 text-left", selected?.id === i.id ? "bg-accent/15 ring-2 ring-accent" : "hover:bg-raised")}
          >
            <CoverImage src={coverUrl(i.sourceId, i.coverUrl, 240)} alt={i.title} className="aspect-[2/3] rounded" />
            <span className="mt-1.5 line-clamp-2 block text-[12px] leading-snug font-semibold">{i.title}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
