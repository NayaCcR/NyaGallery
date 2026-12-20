import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AssetCard, AssetCardSkeleton } from "@/components/gallery/asset-card";
import type { AssetView } from "@/lib/types";
import { isHiddenTag, isTechnicalTag } from "@/lib/utils";

const BREAKPOINTS: Array<[number, number]> = [
  [1680, 7],
  [1400, 6],
  [1150, 5],
  [880, 4],
  [600, 3],
  [0, 2],
];

function columnsForWidth(width: number): number {
  for (const [min, cols] of BREAKPOINTS) {
    if (width >= min) return cols;
  }
  return 2;
}

function useContainerWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const sync = () => {
      const next = el.clientWidth;
      if (next > 0) setWidth((prev) => (Math.abs(prev - next) >= 1 ? next : prev));
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return [ref, width] as const;
}

function workGroupKey(asset: AssetView): string {
  return asset.source && asset.source_id ? `${asset.source}:${asset.source_id}` : asset.asset_key;
}

function clampRatio(asset: AssetView): number {
  if (!asset.width || !asset.height) return 1.4;
  return Math.min(2.4, Math.max(0.42, asset.height / asset.width));
}

function estimateChromeHeight(asset: AssetView): number {
  const hasArtist = Boolean(asset.artist_name || asset.uploader_username);
  const hasTags = (asset.derived_tags || []).some(
    (tag) => !isHiddenTag(tag) && !isTechnicalTag(tag) && !tag.startsWith("artist:") && !tag.startsWith("meta:")
  );
  return 34 + (hasArtist ? 20 : 0) + (hasTags ? 34 : 10);
}

function findScrollRoot(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node && node !== document.body && node !== document.documentElement) {
    const oy = getComputedStyle(node).overflowY;
    if (oy === "auto" || oy === "scroll" || oy === "overlay") {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

/**
 * Dual-observer scroll fly-in controller for masonry cards:
 * - Observes each card's outer `.ng-masonry-slot` (never the inner `.ng-masonry-fly`).
 * - Triggers wave-staggered fly-in when a card enters the viewport from below or above.
 * - Pauses off-screen reset while cards are elastically squeezing/reflowing so visible cards never flicker.
 */
function useMasonryFlyIn(
  containerRef: React.RefObject<HTMLDivElement | null>,
  suppressResetUntilRef: React.RefObject<number>
) {
  const slotsRef = useRef<Set<HTMLDivElement>>(new Set());
  const revealObsRef = useRef<IntersectionObserver | null>(null);
  const resetObsRef = useRef<IntersectionObserver | null>(null);
  const pendingRafRef = useRef<WeakMap<HTMLElement, number>>(new WeakMap());
  const activeRafIdsRef = useRef<Set<number>>(new Set());

  const cancelPendingRaf = useCallback((fly: HTMLElement) => {
    const prev = pendingRafRef.current.get(fly);
    if (prev !== undefined) {
      cancelAnimationFrame(prev);
      pendingRafRef.current.delete(fly);
      activeRafIdsRef.current.delete(prev);
    }
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof IntersectionObserver === "undefined") return;

    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const root = findScrollRoot(container);

    const scheduleReveal = (fly: HTMLElement, delayMs: number) => {
      cancelPendingRaf(fly);
      fly.style.setProperty("--ng-delay", `${delayMs}ms`);
      const id = requestAnimationFrame(() => {
        pendingRafRef.current.delete(fly);
        activeRafIdsRef.current.delete(id);
        fly.dataset.reveal = "in";
      });
      pendingRafRef.current.set(fly, id);
      activeRafIdsRef.current.add(id);
    };

    const revealObs = new IntersectionObserver(
      (entries) => {
        const entering: Array<{ entry: IntersectionObserverEntry; fly: HTMLElement }> = [];
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const fly = (entry.target as HTMLElement).firstElementChild as HTMLElement | null;
          if (!fly || fly.dataset.reveal === "in") continue;
          entering.push({ entry, fly });
        }
        if (entering.length === 0) return;

        if (reducedMotion) {
          for (const { fly } of entering) {
            cancelPendingRaf(fly);
            fly.style.removeProperty("--ng-delay");
            fly.dataset.reveal = "in";
          }
          return;
        }

        const fromAbove = entering.every(({ fly }) => fly.dataset.reveal === "above");
        entering.sort((a, b) => {
          const ra = a.entry.boundingClientRect;
          const rb = b.entry.boundingClientRect;
          const dy = fromAbove ? rb.bottom - ra.bottom : ra.top - rb.top;
          if (Math.abs(dy) > 24) return dy;
          return ra.left - rb.left;
        });

        entering.forEach(({ fly }, idx) => {
          scheduleReveal(fly, Math.min(idx, 7) * 44);
        });
      },
      { root, rootMargin: "-12px 0px -12px 0px", threshold: 0 }
    );

    const resetObs = new IntersectionObserver(
      (entries) => {
        if (reducedMotion) return;
        if (performance.now() < (suppressResetUntilRef.current ?? 0)) return;
        for (const entry of entries) {
          if (entry.isIntersecting) continue;
          const fly = (entry.target as HTMLElement).firstElementChild as HTMLElement | null;
          if (!fly) continue;
          const rootTop = entry.rootBounds ? entry.rootBounds.top : 0;
          const rootBottom = entry.rootBounds ? entry.rootBounds.bottom : window.innerHeight;
          cancelPendingRaf(fly);
          fly.style.removeProperty("--ng-delay");
          if (entry.boundingClientRect.bottom < rootTop) {
            fly.dataset.reveal = "above";
          } else if (entry.boundingClientRect.top > rootBottom) {
            fly.dataset.reveal = "below";
          }
        }
      },
      { root, rootMargin: "80px 0px 80px 0px", threshold: 0 }
    );

    revealObsRef.current = revealObs;
    resetObsRef.current = resetObs;

    for (const slot of slotsRef.current) {
      revealObs.observe(slot);
      resetObs.observe(slot);
    }

    return () => {
      revealObs.disconnect();
      resetObs.disconnect();
      revealObsRef.current = null;
      resetObsRef.current = null;
      for (const id of activeRafIdsRef.current) cancelAnimationFrame(id);
      activeRafIdsRef.current.clear();
    };
  }, [cancelPendingRaf, containerRef, suppressResetUntilRef]);

  const observeSlot = useCallback((slotEl: HTMLDivElement) => {
    const fly = slotEl.firstElementChild as HTMLElement | null;
    if (fly && !fly.dataset.reveal) {
      const reduced =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      if (reduced || typeof IntersectionObserver === "undefined") {
        fly.dataset.reveal = "in";
      } else {
        const rect = slotEl.getBoundingClientRect();
        fly.dataset.reveal = rect.bottom < 0 ? "above" : "below";
      }
    }
    slotsRef.current.add(slotEl);
    revealObsRef.current?.observe(slotEl);
    resetObsRef.current?.observe(slotEl);
  }, []);

  const unobserveSlot = useCallback(
    (slotEl: HTMLDivElement) => {
      const fly = slotEl.firstElementChild as HTMLElement | null;
      if (fly) cancelPendingRaf(fly);
      slotsRef.current.delete(slotEl);
      revealObsRef.current?.unobserve(slotEl);
      resetObsRef.current?.unobserve(slotEl);
    },
    [cancelPendingRaf]
  );

  return { observeSlot, unobserveSlot };
}

function MasonrySlot({
  assetKey,
  x,
  y,
  col,
  width,
  observeSlot,
  unobserveSlot,
  registerMeasure,
  unregisterMeasure,
  children,
}: {
  assetKey: string;
  x: number;
  y: number;
  col: number;
  width: number;
  observeSlot: (el: HTMLDivElement) => void;
  unobserveSlot: (el: HTMLDivElement) => void;
  registerMeasure: (key: string, el: HTMLDivElement) => void;
  unregisterMeasure: (key: string, el: HTMLDivElement) => void;
  children: ReactNode;
}) {
  const slotRef = useRef<HTMLDivElement>(null);
  const flyRef = useRef<HTMLDivElement>(null);

  // Snap to initial coordinates before first paint, then enable elastic squeeze & spring reflow.
  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (!slot) return;
    slot.dataset.positioned = "false";
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        slot.dataset.positioned = "true";
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, []);

  useEffect(() => {
    const slot = slotRef.current;
    const fly = flyRef.current;
    if (!slot || !fly) return;
    observeSlot(slot);
    registerMeasure(assetKey, fly);
    return () => {
      unregisterMeasure(assetKey, fly);
      unobserveSlot(slot);
    };
  }, [assetKey, observeSlot, registerMeasure, unobserveSlot, unregisterMeasure]);

  return (
    <div
      ref={slotRef}
      data-asset-key={assetKey}
      className="ng-masonry-slot"
      style={
        {
          width: `${width}px`,
          transform: `translate3d(${x}px, ${y}px, 0)`,
          "--ng-squish-delay": `${Math.min(col, 6) * 26}ms`,
        } as React.CSSProperties
      }
    >
      <div ref={flyRef} className="ng-masonry-fly">
        {children}
      </div>
    </div>
  );
}

/**
 * Flat elastic-squeeze masonry:
 * - Every card stays mounted directly under the single container keyed by `asset_key`, so resizing or
 *   rotating NEVER unmounts or reloads images.
 * - Width & slot coordinates transition with soft elastic spring easing, plus a subtle directional
 *   squash-and-stretch ripple when crossing column breakpoints or rotating orientation.
 */
export function MasonryGrid({
  assets,
  fitMode,
  activeTags,
  onTagClick,
  collapseWorks = true,
  selectionMode = false,
  selectedKeys,
  onToggleSelect,
}: {
  assets: AssetView[];
  fitMode: "fill" | "fit";
  activeTags?: string[];
  onTagClick?: (tag: string) => void;
  collapseWorks?: boolean;
  selectionMode?: boolean;
  selectedKeys?: Set<string>;
  onToggleSelect?: (assetKey: string) => void;
}) {
  const [containerRef, measuredWidth] = useContainerWidth<HTMLDivElement>();
  const suppressResetUntilRef = useRef(0);
  const { observeSlot, unobserveSlot } = useMasonryFlyIn(containerRef, suppressResetUntilRef);

  const [ready, setReady] = useState(false);
  const [reflowing, setReflowing] = useState(false);
  const [squishDir, setSquishDir] = useState<"none" | "narrow" | "wide">("none");
  const prevWidthRef = useRef(0);
  const prevColsRef = useRef(0);
  const squishTimerRef = useRef(0);
  const reflowTimerRef = useRef(0);

  // Per-card chrome heights measured from each element's own live width/height so elastic width
  // animation never drifts or causes vertical overlaps.
  const chromeHeightsRef = useRef<Map<string, number>>(new Map());
  const ratioByKeyRef = useRef<Map<string, number>>(new Map());
  const nodeKeyMapRef = useRef<WeakMap<Element, string>>(new WeakMap());
  const cardObsRef = useRef<ResizeObserver | null>(null);
  const flushRafRef = useRef(0);
  const [measureTick, setMeasureTick] = useState(0);

  const effectiveWidth =
    measuredWidth > 0
      ? measuredWidth
      : typeof window !== "undefined"
        ? Math.max(320, window.innerWidth - 48)
        : 1024;
  const columns = columnsForWidth(effectiveWidth);
  const gap = effectiveWidth >= 1024 ? 16 : 12;
  const colWidth = Math.max(120, (effectiveWidth - gap * (columns - 1)) / columns);

  useEffect(() => {
    if (measuredWidth <= 0) return;
    if (prevWidthRef.current === 0) {
      prevWidthRef.current = measuredWidth;
      prevColsRef.current = columns;
      const id = requestAnimationFrame(() => setReady(true));
      return () => cancelAnimationFrame(id);
    }

    const deltaW = measuredWidth - prevWidthRef.current;
    const colsChanged = prevColsRef.current !== columns;
    prevWidthRef.current = measuredWidth;
    prevColsRef.current = columns;

    if (Math.abs(deltaW) < 1) return;

    suppressResetUntilRef.current = performance.now() + 700;
    setReflowing(true);
    if (reflowTimerRef.current) window.clearTimeout(reflowTimerRef.current);
    reflowTimerRef.current = window.setTimeout(() => {
      reflowTimerRef.current = 0;
      setReflowing(false);
    }, 620);

    // Fire a gentle squash-and-stretch impulse on column-count changes or sudden orientation/maximize jumps.
    if (colsChanged || Math.abs(deltaW) >= 72) {
      const nextDir: "narrow" | "wide" = deltaW < 0 ? "narrow" : "wide";
      setSquishDir("none");
      const raf = requestAnimationFrame(() => {
        setSquishDir(nextDir);
      });
      if (squishTimerRef.current) window.clearTimeout(squishTimerRef.current);
      squishTimerRef.current = window.setTimeout(() => {
        squishTimerRef.current = 0;
        setSquishDir("none");
      }, 640);
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [columns, measuredWidth]);

  useEffect(() => {
    return () => {
      if (reflowTimerRef.current) window.clearTimeout(reflowTimerRef.current);
      if (squishTimerRef.current) window.clearTimeout(squishTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      let dirty = false;
      for (const entry of entries) {
        const key = nodeKeyMapRef.current.get(entry.target);
        if (!key) continue;
        const el = entry.target as HTMLElement;
        const curW = el.offsetWidth;
        const totalH = el.offsetHeight;
        if (curW <= 0 || totalH <= 0) continue;
        const ratio = ratioByKeyRef.current.get(key) ?? 1.4;
        const chrome = Math.max(0, totalH - curW * ratio);
        const prev = chromeHeightsRef.current.get(key);
        if (prev === undefined || Math.abs(prev - chrome) >= 1.5) {
          chromeHeightsRef.current.set(key, chrome);
          dirty = true;
        }
      }
      if (dirty && !flushRafRef.current) {
        flushRafRef.current = requestAnimationFrame(() => {
          flushRafRef.current = 0;
          setMeasureTick((v) => v + 1);
        });
      }
    });
    cardObsRef.current = ro;
    return () => {
      ro.disconnect();
      cardObsRef.current = null;
      if (flushRafRef.current) {
        cancelAnimationFrame(flushRafRef.current);
        flushRafRef.current = 0;
      }
    };
  }, []);

  const registerMeasure = useCallback((key: string, el: HTMLDivElement) => {
    nodeKeyMapRef.current.set(el, key);
    cardObsRef.current?.observe(el);
    const curW = el.offsetWidth;
    const totalH = el.offsetHeight;
    if (curW > 0 && totalH > 0) {
      const ratio = ratioByKeyRef.current.get(key) ?? 1.4;
      const chrome = Math.max(0, totalH - curW * ratio);
      const prev = chromeHeightsRef.current.get(key);
      if (prev === undefined || Math.abs(prev - chrome) >= 1.5) {
        chromeHeightsRef.current.set(key, chrome);
        if (!flushRafRef.current) {
          flushRafRef.current = requestAnimationFrame(() => {
            flushRafRef.current = 0;
            setMeasureTick((v) => v + 1);
          });
        }
      }
    }
  }, []);

  const unregisterMeasure = useCallback((_key: string, el: HTMLDivElement) => {
    cardObsRef.current?.unobserve(el);
    nodeKeyMapRef.current.delete(el);
  }, []);

  const displayItems = useMemo(() => {
    if (!collapseWorks) return assets.map((asset) => ({ asset, count: 1 }));
    const groups = new Map<string, { asset: AssetView; count: number }>();
    for (const asset of assets) {
      const key = workGroupKey(asset);
      const current = groups.get(key);
      if (!current) {
        groups.set(key, { asset, count: 1 });
        continue;
      }
      current.count += 1;
      if ((asset.page_index ?? 0) < (current.asset.page_index ?? 0)) current.asset = asset;
    }
    return Array.from(groups.values());
  }, [assets, collapseWorks]);

  const layout = useMemo(() => {
    void measureTick;
    const colHeights = new Array<number>(columns).fill(0);
    const items: Array<{ asset: AssetView; count: number; x: number; y: number; col: number }> = [];
    const ratioMap = ratioByKeyRef.current;

    for (const item of displayItems) {
      const key = item.asset.asset_key;
      const ratio = clampRatio(item.asset);
      ratioMap.set(key, ratio);

      let targetCol = 0;
      for (let c = 1; c < columns; c++) {
        if (colHeights[c] < colHeights[targetCol] - 1) targetCol = c;
      }

      const x = Math.round(targetCol * (colWidth + gap) * 100) / 100;
      const y = Math.round(colHeights[targetCol]);
      const chrome = chromeHeightsRef.current.get(key) ?? estimateChromeHeight(item.asset);
      const itemHeight = colWidth * ratio + chrome;

      items.push({ asset: item.asset, count: item.count, x, y, col: targetCol });
      colHeights[targetCol] += itemHeight + gap;
    }

    const maxH = colHeights.length > 0 ? Math.max(...colHeights) - gap : 0;
    return {
      items,
      totalHeight: Math.max(0, Math.ceil(maxH)),
    };
  }, [columns, colWidth, displayItems, gap, measureTick]);

  return (
    <div
      ref={containerRef}
      data-ready={ready ? "true" : "false"}
      data-reflowing={reflowing ? "true" : "false"}
      data-squish={squishDir}
      className="ng-masonry-canvas relative w-full"
      style={{ height: `${layout.totalHeight}px` }}
    >
      {layout.items.map(({ asset, count, x, y, col }) => (
        <MasonrySlot
          key={asset.asset_key}
          assetKey={asset.asset_key}
          x={x}
          y={y}
          col={col}
          width={colWidth}
          observeSlot={observeSlot}
          unobserveSlot={unobserveSlot}
          registerMeasure={registerMeasure}
          unregisterMeasure={unregisterMeasure}
        >
          <AssetCard
            asset={asset}
            fitMode={fitMode}
            activeTags={activeTags}
            onTagClick={onTagClick}
            groupCount={count}
            selectionMode={selectionMode}
            selected={selectedKeys?.has(asset.asset_key) ?? false}
            onToggleSelect={onToggleSelect}
          />
        </MasonrySlot>
      ))}
    </div>
  );
}

const SKELETON_RATIOS = [1.4, 0.75, 1.2, 1.6, 1, 0.66, 1.33, 1.5, 0.9, 1.25, 1.75, 0.8];

/** Masonry-shaped loading placeholder that matches the final layout. */
export function MasonrySkeleton({ count = 14 }: { count?: number }) {
  const [containerRef, width] = useContainerWidth<HTMLDivElement>();
  const columns = columnsForWidth(width > 0 ? width : 1024);
  const cols = Array.from({ length: columns }, (_, c) =>
    Array.from({ length: Math.ceil(count / columns) }, (_, r) => SKELETON_RATIOS[(c * 5 + r * 3) % SKELETON_RATIOS.length])
  );
  return (
    <div
      ref={containerRef}
      className="grid gap-3 lg:gap-4"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
      aria-busy="true"
    >
      {cols.map((ratios, i) => (
        <div key={i} className="flex min-w-0 flex-col gap-3 lg:gap-4">
          {ratios.map((ratio, j) => (
            <AssetCardSkeleton key={j} ratio={ratio} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function countVisibleItems(assets: AssetView[], collapseWorks: boolean): number {
  if (!collapseWorks) return assets.length;
  return new Set(assets.map(workGroupKey)).size;
}
