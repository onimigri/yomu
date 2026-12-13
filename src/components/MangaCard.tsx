import clsx from "clsx";
import { ArrowDownToLine } from "lucide-react";
import { memo, useState, type MouseEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";

/** Cover with a skeleton while loading and a screentone fallback on error. */
export const CoverImage = memo(function CoverImage({
  src,
  alt,
  className,
  eager,
}: {
  src: string | null;
  alt: string;
  className?: string;
  eager?: boolean;
}) {
  const [state, setState] = useState<"loading" | "loaded" | "error">(src ? "loading" : "error");
  return (
    <div className={clsx("relative overflow-hidden bg-raised", className)}>
      {state === "loading" && <div className="skeleton absolute inset-0 rounded-none" />}
      {src && state !== "error" && (
        <img
          key={src}
          src={src}
          alt={alt}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          draggable={false}
          onLoad={() => setState("loaded")}
          onError={() => setState("error")}
          className={clsx(
            "absolute inset-0 size-full object-cover transition-opacity duration-300",
            state === "loaded" ? "opacity-100" : "opacity-0",
          )}
        />
      )}
      {state === "error" && <CoverFallback title={alt} />}
    </div>
  );
});

function CoverFallback({ title }: { title: string }) {
  const initials = title
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0])
    .join("")
    .toUpperCase();
  return (
    <div className="absolute inset-0 flex items-center justify-center text-line">
      <div
        className="absolute inset-0 opacity-70"
        style={{
          backgroundImage: "radial-gradient(currentColor 1.1px, transparent 1.3px)",
          backgroundSize: "7px 7px",
        }}
      />
      <span className="relative text-[30px] font-extrabold tracking-tight text-faint">{initials || "?"}</span>
    </div>
  );
}

export interface MangaCardProps {
  to?: string;
  onClick?: (e: MouseEvent) => void;
  title: string;
  cover: string | null;
  subtitle?: ReactNode;
  unread?: number;
  newCount?: number;
  downloaded?: number;
  inLibrary?: boolean;
  selected?: boolean;
  overlay?: ReactNode;
  onContextMenu?: (e: MouseEvent) => void;
}

/**
 * A manga volume. Unread chapters show on an obi, the paper band wrapped
 * around printed volumes; library entries in browse lists get a bookmark ribbon.
 */
export const MangaCard = memo(function MangaCard({
  to,
  onClick,
  title,
  cover,
  subtitle,
  unread = 0,
  newCount = 0,
  downloaded = 0,
  inLibrary,
  selected,
  overlay,
  onContextMenu,
}: MangaCardProps) {
  const body = (
    <>
      <div
        className={clsx(
          "relative aspect-[2/3] overflow-hidden rounded-md ring-1 transition-[box-shadow,filter] duration-200",
          selected ? "ring-2 ring-accent" : "ring-line/70 group-hover:ring-faint/70",
        )}
      >
        <CoverImage src={cover} alt={title} className="size-full transition-[filter] duration-200 group-hover:brightness-110" />
        {inLibrary && (
          <span
            title="In your library"
            className="absolute top-0 right-2.5 h-6 w-3.5 bg-accent shadow-md"
            style={{ clipPath: "polygon(0 0, 100% 0, 100% 100%, 50% 72%, 0 100%)" }}
          />
        )}
        {(unread > 0 || downloaded > 0) && (
          <div className="absolute inset-x-0 bottom-[7%] flex h-[22px] items-center justify-between gap-1 bg-accent/95 px-2 text-[11.5px] font-bold text-accent-ink shadow-[0_1px_0_rgb(0_0_0/0.25)]">
            <span className="tabular truncate">
              {newCount > 0 ? `${newCount} new` : unread > 0 ? `${unread} unread` : "Downloaded"}
            </span>
            {downloaded > 0 && (
              <span className="flex items-center gap-0.5" title={`${downloaded} downloaded`}>
                <ArrowDownToLine className="size-3" strokeWidth={2.75} />
                <span className="tabular">{downloaded}</span>
              </span>
            )}
          </div>
        )}
        {overlay}
      </div>
      <div className="mt-2 px-0.5">
        <h3 className="line-clamp-2 text-[13px] leading-[1.35] font-semibold text-ink" title={title}>
          {title}
        </h3>
        {subtitle && <div className="mt-0.5 truncate text-[12px] text-faint">{subtitle}</div>}
      </div>
    </>
  );
  const cls = "group block min-w-0 rounded-md outline-offset-4";
  if (to)
    return (
      <Link to={to} onClick={onClick} onContextMenu={onContextMenu} className={cls} draggable={false}>
        {body}
      </Link>
    );
  return (
    <button onClick={onClick} onContextMenu={onContextMenu} className={clsx(cls, "w-full text-left")}>
      {body}
    </button>
  );
});

export function CardSkeleton() {
  return (
    <div>
      <div className="skeleton aspect-[2/3] rounded-md" />
      <div className="skeleton mt-2.5 h-3.5 w-4/5 rounded" />
      <div className="skeleton mt-1.5 h-3 w-1/2 rounded" />
    </div>
  );
}
