import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { filmScrollOffset } from "./chat-transcript.js";

interface VirtualFilmLayout {
  resetKey: string;
  keys: string[];
  heights: number[];
  offsets: number[];
  totalHeight: number;
}

interface VirtualFilmAnchor {
  key: string;
  offset: number;
  stickToBottom: boolean;
}

export function VirtualFilm<T>({
  items,
  itemKey,
  renderItem,
  resetKey,
  scrollRef,
  jump,
  startAtBottom = false,
  onViewportItem,
}: {
  items: T[];
  itemKey: (item: T, index: number) => string;
  renderItem: (item: T, index: number) => ReactNode;
  resetKey: string;
  scrollRef: RefObject<HTMLDivElement | null>;
  jump?: { key: string };
  startAtBottom?: boolean;
  onViewportItem?: (item: T) => void;
}) {
  const filmRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<VirtualFilmLayout>({
    resetKey: "",
    keys: [],
    heights: [],
    offsets: [],
    totalHeight: 0,
  });
  const resizeAnchorRef = useRef<VirtualFilmAnchor | null>(null);
  const measurementFrameRef = useRef(0);
  const [layoutRevision, setLayoutRevision] = useState(0);
  const [range, setRange] = useState(() => ({ start: startAtBottom ? Math.max(0, items.length - 18) : 0, end: startAtBottom ? items.length : 18 }));
  const lastJump = useRef<typeof jump>(undefined);

  const readAnchor = (scroll: HTMLElement, film: HTMLElement, current: VirtualFilmLayout) => {
    const viewport = Math.max(0, scroll.scrollTop - filmScrollOffset(film, scroll));
    let low = 0;
    let high = current.offsets.length;
    while (low < high) {
      const index = (low + high) >> 1;
      if (current.offsets[index] + current.heights[index] <= viewport) low = index + 1;
      else high = index;
    }
    const index = Math.min(low, current.keys.length - 1);
    return { key: current.keys[index], index, offset: Math.max(0, viewport - current.offsets[index]),
      stickToBottom: startAtBottom && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 24 };
  };

  useLayoutEffect(() => () => {
    cancelAnimationFrame(measurementFrameRef.current);
    measurementFrameRef.current = 0;
  }, [resetKey]);

  if (layoutRef.current.resetKey !== resetKey) {
    layoutRef.current = {
      resetKey,
      keys: [],
      heights: [],
      offsets: [],
      totalHeight: 0,
    };
  }

  const layout = layoutRef.current;
  {
    const nextKeys = items.map(itemKey);
    if (
      nextKeys.length !== layout.keys.length ||
      nextKeys.some((key, index) => key !== layout.keys[index])
    ) {
      const scroll = scrollRef.current;
      const film = filmRef.current;
      if (layout.keys.length && scroll && film && !resizeAnchorRef.current)
        resizeAnchorRef.current = readAnchor(scroll, film, layout);
      // Regrouping can replace an earlier row while the last key stays intact.
      // A positional cache would then assign another message's height to it.
      const heightsByKey = new Map(
        layout.keys.map((key, index) => [key, layout.heights[index]]),
      );
      layout.keys = nextKeys;
      layout.heights = nextKeys.map((key) => heightsByKey.get(key) ?? 120);
      layout.offsets = [];
      layout.totalHeight = 0;
      layout.heights.forEach((height) => {
        layout.offsets.push(layout.totalHeight);
        layout.totalHeight += height;
      });
    }
  }

  const updateRange = useCallback(() => {
    const scroll = scrollRef.current;
    const film = filmRef.current;
    if (!scroll || !film || items.length === 0) return;
    const overscan = Math.max(700, scroll.clientHeight);
    const filmTop = filmScrollOffset(film, scroll);
    const viewportTop = Math.max(
      0,
      scroll.scrollTop - filmTop - overscan,
    );
    const viewportBottom =
      scroll.scrollTop - filmTop + scroll.clientHeight + overscan;
    const current = layoutRef.current;
    const view = readAnchor(scroll, film, current);
    const item = items[view.index];
    if (item) onViewportItem?.(item);
    let low = 0;
    let high = current.offsets.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (current.offsets[middle] + current.heights[middle] < viewportTop)
        low = middle + 1;
      else high = middle;
    }
    const start = low;
    low = start;
    high = current.offsets.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (current.offsets[middle] <= viewportBottom) low = middle + 1;
      else high = middle;
    }
    const end = Math.max(start, low);
    setRange((value) =>
      value.start === start && value.end === end ? value : { start, end },
    );
  }, [items, onViewportItem, scrollRef, startAtBottom]);

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (scroll && startAtBottom) scroll.scrollTop = scroll.scrollHeight;
  }, [resetKey]);

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    const film = filmRef.current;
    if (!scroll || !film) return;
    const current = layoutRef.current;
    const newJump = jump && lastJump.current !== jump ? jump : undefined;
    const target = newJump ? current.keys.indexOf(newJump.key) : -1;
    const anchor = resizeAnchorRef.current;
    if (newJump?.key === "end") {
      lastJump.current = jump;
      scroll.scrollTop = scroll.scrollHeight;
    } else if (target >= 0) {
      lastJump.current = jump;
      scroll.scrollTop = filmScrollOffset(film, scroll) + current.offsets[target];
    } else if (anchor?.stickToBottom) {
      scroll.scrollTop = scroll.scrollHeight;
    } else if (anchor) {
      const index = current.keys.indexOf(anchor.key);
      if (index >= 0) {
        const offset = Math.min(
          anchor.offset,
          Math.max(0, current.heights[index] - 1),
        );
        scroll.scrollTop = Math.max(
          0,
          filmScrollOffset(film, scroll) + current.offsets[index] + offset,
        );
      }
    }
    resizeAnchorRef.current = null;
    updateRange();
  }, [jump, layoutRevision, scrollRef, updateRange]);

  useLayoutEffect(() => {
    updateRange();
    const scroll = scrollRef.current;
    if (!scroll) return;
    let frame = 0;
    let measuredWidth = scroll.clientWidth;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateRange);
    };
    scroll.addEventListener("scroll", schedule, { passive: true });
    const observer = new ResizeObserver(() => {
      if (Math.abs(scroll.clientWidth - measuredWidth) > 1) {
        measuredWidth = scroll.clientWidth;
        const film = filmRef.current;
        const current = layoutRef.current;
        if (film && current.keys.length > 0) {
          resizeAnchorRef.current = readAnchor(scroll, film, current);
        }
        setLayoutRevision(value => value + 1);
      }
      schedule();
    });
    observer.observe(scroll);
    return () => {
      cancelAnimationFrame(frame);
      scroll.removeEventListener("scroll", schedule);
      observer.disconnect();
    };
  }, [layoutRevision, scrollRef, updateRange]);

  useLayoutEffect(() => {
    const film = filmRef.current;
    if (!film) return;
    const measureRows = (rows: HTMLElement[]) => {
      let changed = false;
      const scroll = scrollRef.current;
      const current = layoutRef.current;
      let anchor: VirtualFilmAnchor | null = null;
      if (scroll && current.keys.length > 0) anchor = readAnchor(scroll, film, current);
      for (const row of rows) {
        const index = Number(row.dataset.virtualIndex);
        const nextHeight = row.getBoundingClientRect().height;
        if (
          !film.contains(row) ||
          !Number.isInteger(index) ||
          index < 0 ||
          index >= current.keys.length ||
          row.dataset.virtualKey !== current.keys[index] ||
          Math.abs((current.heights[index] ?? 0) - nextHeight) < 0.5
        )
          continue;
        const difference = nextHeight - current.heights[index];
        current.heights[index] = nextHeight;
        current.totalHeight += difference;
        for (let next = index + 1; next < current.offsets.length; next += 1)
          current.offsets[next] += difference;
        changed = true;
      }
      if (changed) {
        if (!resizeAnchorRef.current) resizeAnchorRef.current = anchor;
        // A collapse can reveal many more rows to measure. Coalesce corrections
        // instead of recursively committing once for each newly visible row.
        if (!measurementFrameRef.current) {
          measurementFrameRef.current = requestAnimationFrame(() => {
            measurementFrameRef.current = 0;
            setLayoutRevision((value) => value + 1);
          });
        }
      }
    };
    const rows = [...film.querySelectorAll<HTMLElement>("[data-virtual-index]")];
    // Measure replacements synchronously before paint, then watch async growth.
    // Reattach after every commit: React may replace nodes without changing range.
    measureRows(rows);
    const observer = new ResizeObserver((entries) =>
      measureRows(entries.map((entry) => entry.target as HTMLElement)),
    );
    rows.forEach((row) => observer.observe(row));
    return () => observer.disconnect();
  });

  const visible: ReactNode[] = [];
  const start = Math.min(range.start, Math.max(0, items.length - 1));
  const end = Math.min(items.length, Math.max(start + 1, range.end));
  for (
    let index = start;
    index < end;
    index += 1
  ) {
    visible.push(
      <div
        className="virtual-film-frame"
        data-virtual-index={index}
        data-virtual-key={itemKey(items[index], index)}
        key={itemKey(items[index], index)}
      >
        {renderItem(items[index], index)}
      </div>,
    );
  }
  return (
    <div
      className="virtual-film"
      ref={filmRef}
    >
      <div className="virtual-film-spacer" aria-hidden="true"
        style={{ height: `${layout.offsets[start] ?? 0}px` }} />
      {visible}
      <div className="virtual-film-spacer" aria-hidden="true"
        style={{ height: `${Math.max(0, layout.totalHeight - (layout.offsets[end] ?? layout.totalHeight))}px` }} />
    </div>
  );
}
