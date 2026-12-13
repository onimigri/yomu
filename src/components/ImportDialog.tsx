import { useQueryClient } from "@tanstack/react-query";
import { FileArchive, Folder, Image as ImageIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, errorMessage } from "../lib/api";
import { toast } from "../stores/ui";
import { Button, Checkbox, Modal, TextInput } from "./ui";

const ARCHIVE = /\.(cbz|cbr|zip|rar)$/i;
const IMAGE = /\.(jpe?g|png|webp|gif|avif|bmp)$/i;

function baseName(p: string) {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

function stem(p: string) {
  return baseName(p).replace(/\.[^.]+$/, "");
}

/** Guess a series name from file names like "Berserk v01.cbz" or "Ch. 3". */
function guessSeries(paths: string[]): string {
  const first = paths[0];
  if (!first) return "";
  if (!ARCHIVE.test(first) && !IMAGE.test(first)) return baseName(first);
  if (IMAGE.test(first)) {
    const parts = first.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 2] ?? "Imported";
  }
  const cleaned = stem(first)
    .replace(/[\[(].*?[\])]/g, " ")
    .replace(/\b(v(ol(ume)?)?|ch(apter)?|c|#)\.?\s*\d+(\.\d+)?.*$/i, " ")
    .replace(/[-_.]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || stem(first);
}

export function ImportDialog({ paths, onClose }: { paths: string[]; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const folders = paths.filter((p) => !ARCHIVE.test(p) && !IMAGE.test(p));
  const archives = paths.filter((p) => ARCHIVE.test(p));
  const images = paths.filter((p) => IMAGE.test(p));
  const multiFolder = folders.length > 1 && archives.length === 0 && images.length === 0;
  const [separate, setSeparate] = useState(multiFolder);
  const [name, setName] = useState(() => guessSeries(paths));
  const [busy, setBusy] = useState(false);

  const summary = useMemo(() => {
    const parts = [];
    if (archives.length) parts.push(`${archives.length} archive${archives.length === 1 ? "" : "s"}`);
    if (folders.length) parts.push(`${folders.length} folder${folders.length === 1 ? "" : "s"}`);
    if (images.length) parts.push(`${images.length} image${images.length === 1 ? "" : "s"}`);
    return parts.join(", ");
  }, [archives.length, folders.length, images.length]);

  const run = async () => {
    setBusy(true);
    try {
      const res = await api.importLocal(paths, separate ? null : name.trim() || null);
      qc.invalidateQueries({ queryKey: ["browse", "local"] });
      onClose();
      if (res.mangaIds.length === 1) {
        await api.setInLibrary(res.mangaIds[0], true);
        qc.invalidateQueries({ queryKey: ["library"] });
        navigate(`/manga/${res.mangaIds[0]}`);
      } else if (res.mangaIds.length > 1) {
        await Promise.all(res.mangaIds.map((id) => api.setInLibrary(id, true)));
        qc.invalidateQueries({ queryKey: ["library"] });
        navigate("/library");
      }
      const skipped = res.skipped ? `, skipped ${res.skipped}` : "";
      toast.success(`Imported ${res.files} file${res.files === 1 ? "" : "s"} into ${res.mangaIds.length} series${skipped}`);
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Add to local library"
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!separate && !name.trim()} onClick={run}>
            Import
          </Button>
        </>
      }
    >
      <p className="text-[13.5px] text-muted">
        {summary}. Files are copied into your local library folder and added to your library.
      </p>
      <ul className="mt-3 max-h-40 space-y-1 overflow-y-auto rounded-lg border border-line bg-sunken p-2">
        {paths.map((p) => (
          <li key={p} className="flex items-center gap-2 truncate px-1 text-[12.5px] text-muted" title={p}>
            {ARCHIVE.test(p) ? (
              <FileArchive className="size-3.5 shrink-0" />
            ) : IMAGE.test(p) ? (
              <ImageIcon className="size-3.5 shrink-0" />
            ) : (
              <Folder className="size-3.5 shrink-0" />
            )}
            <span className="truncate">{baseName(p)}</span>
          </li>
        ))}
      </ul>
      {folders.length > 1 && (
        <div className="mt-4">
          <Checkbox checked={separate} onChange={setSeparate} label="Import each folder as its own series" />
        </div>
      )}
      {!separate && (
        <label className="mt-4 block">
          <span className="mb-1.5 block text-[12.5px] font-semibold text-muted">Series name</span>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && run()} />
          <span className="mt-1.5 block text-[12px] text-faint">Each archive or folder becomes a chapter of this series.</span>
        </label>
      )}
    </Modal>
  );
}
