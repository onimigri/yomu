import { openUrl } from "@tauri-apps/plugin-opener";
import { BookOpenCheck, ExternalLink as ExternalIcon, ShoppingBag } from "lucide-react";
import type { ExternalLink } from "../lib/types";

export function openExternal(url: string) {
  openUrl(url).catch(() => {});
}

/** Links to licensed reading services, stores and trackers. */
export function ExternalLinks({ links }: { links: ExternalLink[] }) {
  const unique = links.filter((l, i) => links.findIndex((x) => x.url === l.url) === i);
  const official = unique.filter((l) => l.kind === "official");
  const stores = unique.filter((l) => l.kind === "store");
  const other = unique.filter((l) => l.kind !== "official" && l.kind !== "store");
  if (!unique.length) return null;
  return (
    <div className="space-y-4">
      {official.length > 0 && (
        <div>
          <h3 className="mb-2 flex items-center gap-1.5 text-[12.5px] font-semibold text-muted">
            <BookOpenCheck className="size-4 text-accent" /> Read officially
          </h3>
          <div className="flex flex-wrap gap-2">
            {official.map((l) => (
              <button
                key={l.url}
                onClick={() => openExternal(l.url)}
                title={l.url}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/10 px-3 text-[13px] font-semibold text-accent hover:bg-accent/20"
              >
                {l.name}
                <ExternalIcon className="size-3.5" />
              </button>
            ))}
          </div>
        </div>
      )}
      {stores.length > 0 && (
        <div>
          <h3 className="mb-2 flex items-center gap-1.5 text-[12.5px] font-semibold text-muted">
            <ShoppingBag className="size-4" /> Buy the volumes
          </h3>
          <div className="flex flex-wrap gap-2">
            {stores.map((l) => (
              <LinkButton key={l.url} link={l} />
            ))}
          </div>
        </div>
      )}
      {other.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {other.map((l) => (
            <LinkButton key={l.url} link={l} />
          ))}
        </div>
      )}
    </div>
  );
}

function LinkButton({ link }: { link: ExternalLink }) {
  return (
    <button
      onClick={() => openExternal(link.url)}
      title={link.url}
      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-[13px] font-medium text-muted hover:border-faint hover:text-ink"
    >
      {link.name}
      <ExternalIcon className="size-3.5" />
    </button>
  );
}
