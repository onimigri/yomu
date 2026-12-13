import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Check, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "../lib/api";
import type { Category } from "../lib/types";
import { toast } from "../stores/ui";
import { Button, Checkbox, ConfirmDialog, IconButton, Modal, TextInput } from "./ui";

function useCategories() {
  return useQuery({ queryKey: ["categories"], queryFn: api.listCategories });
}

export function ManageCategoriesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: cats = [] } = useCategories();
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);
  const [confirm, setConfirm] = useState<Category | null>(null);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["categories"] });
    qc.invalidateQueries({ queryKey: ["library"] });
  };
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const add = () =>
    name.trim() &&
    run(async () => {
      await api.createCategory(name.trim());
      setName("");
    });
  const move = (i: number, dir: -1 | 1) => {
    const ids = cats.map((c) => c.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    run(() => api.reorderCategories(ids));
  };

  return (
    <Modal open={open} onClose={onClose} title="Categories" width={460} footer={<Button onClick={onClose}>Done</Button>}>
      <div className="flex gap-2">
        <TextInput value={name} placeholder="New category name" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={add} disabled={!name.trim()}>
          Add
        </Button>
      </div>
      {cats.length === 0 ? (
        <p className="mt-5 text-[13px] text-muted">Group your library into shelves like "Reading", "Plan to read" or "Favourites".</p>
      ) : (
        <ul className="mt-4 divide-y divide-line rounded-lg border border-line">
          {cats.map((c, i) => (
            <li key={c.id} className="flex items-center gap-2 px-3 py-2">
              {editing?.id === c.id ? (
                <>
                  <TextInput
                    autoFocus
                    value={editing.name}
                    onChange={(e) => setEditing({ id: c.id, name: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") run(() => api.renameCategory(c.id, editing.name)).then(() => setEditing(null));
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        setEditing(null);
                      }
                    }}
                    className="h-8"
                  />
                  <IconButton label="Save name" size="sm" onClick={() => run(() => api.renameCategory(c.id, editing.name)).then(() => setEditing(null))}>
                    <Check className="size-4" />
                  </IconButton>
                </>
              ) : (
                <>
                  <span className="flex-1 truncate text-[13.5px] font-semibold">{c.name}</span>
                  <span className="tabular mr-1 text-[12px] text-faint">{c.count}</span>
                  <IconButton label="Move up" size="sm" disabled={i === 0} onClick={() => move(i, -1)}>
                    <ArrowUp className="size-4" />
                  </IconButton>
                  <IconButton label="Move down" size="sm" disabled={i === cats.length - 1} onClick={() => move(i, 1)}>
                    <ArrowDown className="size-4" />
                  </IconButton>
                  <IconButton label="Rename" size="sm" onClick={() => setEditing({ id: c.id, name: c.name })}>
                    <Pencil className="size-4" />
                  </IconButton>
                  <IconButton label="Delete" size="sm" onClick={() => setConfirm(c)}>
                    <Trash2 className="size-4" />
                  </IconButton>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={!!confirm}
        title={`Delete "${confirm?.name}"?`}
        message="Series in this category stay in your library."
        confirmLabel="Delete category"
        danger
        onConfirm={() => confirm && run(() => api.deleteCategory(confirm.id))}
        onClose={() => setConfirm(null)}
      />
    </Modal>
  );
}

/** Choose the categories of one or more library entries. */
export function SetCategoriesDialog({
  mangaIds,
  initial,
  onClose,
  onDone,
}: {
  mangaIds: number[];
  initial: number[];
  onClose: () => void;
  onDone?: () => void;
}) {
  const qc = useQueryClient();
  const { data: cats = [] } = useCategories();
  const [selected, setSelected] = useState<Set<number>>(new Set(initial));
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const toggle = (id: number) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  const add = async () => {
    if (!name.trim()) return;
    try {
      const id = await api.createCategory(name.trim());
      setName("");
      setSelected(new Set([...selected, id]));
      qc.invalidateQueries({ queryKey: ["categories"] });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const save = async () => {
    setBusy(true);
    try {
      await api.setMangaCategories(mangaIds, [...selected]);
      qc.invalidateQueries({ queryKey: ["library"] });
      qc.invalidateQueries({ queryKey: ["categories"] });
      for (const id of mangaIds) qc.invalidateQueries({ queryKey: ["manga", id] });
      onDone?.();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={mangaIds.length > 1 ? `Categories for ${mangaIds.length} series` : "Categories"}
      width={420}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      {cats.length === 0 && <p className="mb-3 text-[13px] text-muted">No categories yet. Create one below.</p>}
      <div className="flex flex-col gap-2.5">
        {cats.map((c) => (
          <Checkbox key={c.id} checked={selected.has(c.id)} onChange={() => toggle(c.id)} label={c.name} />
        ))}
      </div>
      <div className="mt-4 flex gap-2">
        <TextInput value={name} placeholder="New category" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
        <Button icon={<Plus className="size-4" />} onClick={add} disabled={!name.trim()}>
          Create
        </Button>
      </div>
    </Modal>
  );
}
