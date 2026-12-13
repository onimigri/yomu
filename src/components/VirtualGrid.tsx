import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef, type ReactNode } from "react";
import { useElementWidth, useScrollElement, useScrollMargin } from "../hooks/useScroll";

/**
 * Virtualized grid of covers. Only rows near the viewport are rendered, so
 * libraries with thousands of entries stay light on memory.
 */
export function VirtualGrid<T>({
  items,
  renderItem,
  getKey,
  minItemWidth,
  gap = 20,
  infoHeight = 54,
  onEndReached,
  footer,
}: {
  items: T[];
  renderItem: (item: T, index: number) => ReactNode;
  getKey: (item: T) => string | number;
  minItemWidth: number;
  gap?: number;
  infoHeight?: number;
  onEndReached?: () => void;
  footer?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const scrollEl = useScrollElement();
  const width = useElementWidth(ref);
  const cols = Math.max(1, Math.floor((width + gap) / (minItemWidth + gap)));
  const itemWidth = width > 0 ? (width - gap * (cols - 1)) / cols : minItemWidth;
  const rowHeight = Math.round(itemWidth * 1.5 + infoHeight + gap);
  const rows = Math.ceil(items.length / cols);
  const margin = useScrollMargin(ref, scrollEl, [width, items.length > 0]);

  const virtualizer = useVirtualizer({
    count: rows,
    getScrollElement: () => scrollEl,
    estimateSize: () => rowHeight,
    overscan: 2,
    scrollMargin: margin,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [rowHeight, virtualizer]);

  const virtualRows = virtualizer.getVirtualItems();
  const lastIndex = virtualRows.length ? virtualRows[virtualRows.length - 1].index : -1;
  useEffect(() => {
    if (onEndReached && rows > 0 && lastIndex >= rows - 2) onEndReached();
  }, [lastIndex, rows, onEndReached]);

  return (
    <>
      <div ref={ref} className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {width > 0 &&
          virtualRows.map((row) => (
            <div
              key={row.key}
              className="absolute top-0 left-0 grid w-full"
              style={{
                height: rowHeight - gap,
                transform: `translateY(${row.start - margin}px)`,
                gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                columnGap: gap,
              }}
            >
              {items.slice(row.index * cols, row.index * cols + cols).map((item, i) => (
                <div key={getKey(item)} className="min-w-0">
                  {renderItem(item, row.index * cols + i)}
                </div>
              ))}
            </div>
          ))}
      </div>
      {footer}
    </>
  );
}
