"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { FloatingPanel, type AppShellNavGroup, type AppShellNavItem, type SelectMenuOption } from "@nayaccr/ui";

export interface AppShellPaneRenderProps {
  paneId: string;
  href: string;
  mode: "column" | "window";
  onHrefChange: (nextHref: string) => void;
}

export interface DeckWorkspaceHandle {
  spawnWindow: (href: string) => void;
  openTabInFocusedWindow: (href: string) => void;
  createSpace: (name?: string) => void;
}

export interface DeckWorkspaceLabels {
  defaultSpaceName?: (index: number) => string;
  newSpace?: string;
  renameSpace?: string;
  closeSpace?: string;
  windowManager?: string;
  windowManagerEmpty?: string;
  tileWindows?: string;
  minimizeAll?: string;
  closeAllWindows?: string;
  newTab?: string;
  closeTab?: string;
  splitSideBySide?: string;
  exitSplit?: string;
  detachTabToWindow?: string;
  closeSplitPane?: string;
  resizeSplit?: string;
  resizeSnapGroup?: string;
  moveToSpace?: string;
  focusWindow?: string;
  minimizeWindow?: string;
  restoreWindow?: string;
  maximizeWindow?: string;
  unmaximizeWindow?: string;
  closeWindow?: string;
  backHistory?: string;
  forwardHistory?: string;
  switchRoute?: string;
  openInNewWindow?: string;
  openInWindowTab?: string;
  blankCanvasHint?: string;
  fallbackPaneHint?: string;
}

export interface DeckWindowTab {
  id: string;
  history: string[];
  historyIndex: number;
}

export type DeckSnapSide = "left" | "right" | null;

export interface DeckWindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DeckWindowState extends DeckWindowRect {
  id: string;
  tabs: DeckWindowTab[];
  activeTabId: string;
  splitTabId: string | null;
  splitRatio: number;
  focusedSlot: "primary" | "split";
  minimized: boolean;
  maximized: boolean;
  snapped: DeckSnapSide;
  restoreRect?: DeckWindowRect;
}

export interface DeckSpaceState {
  id: string;
  name: string;
  windows: DeckWindowState[];
  snapSplitRatio?: number;
}

export type DeckColumnState = DeckWindowTab & { width?: number };

interface PersistedDeckStateV2 {
  version: 2;
  spaces: DeckSpaceState[];
  activeSpaceId: string;
}

export type DeckEnterDirection = "left" | "top" | "bottom";

export interface DeckWorkspaceProps {
  groups: ReadonlyArray<AppShellNavGroup>;
  pathname: string;
  storageKey?: string;
  bottomInset?: number;
  enterFrom?: DeckEnterDirection;
  labels?: DeckWorkspaceLabels;
  renderPane?: (props: AppShellPaneRenderProps) => React.ReactNode;
  children?: React.ReactNode;
}

type ResizeDirection = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";
type SnapPreviewMode = "left" | "right" | "maximize" | null;

const MIN_WIN_WIDTH = 360;
const MIN_WIN_HEIGHT = 250;
const MAX_HISTORY_ENTRIES = 40;

/** Physical window drag & inertial coasting constants */
const DRAG_FOLLOW_TAU_MS = 26;
const DRAG_COAST_TAU_MS = 98;
const DRAG_SETTLE_TAU_MS = 58;
const DRAG_INERTIA_HORIZON_MS = 72;
const DRAG_MAX_GLIDE_PX = 88;
const DRAG_VELOCITY_WINDOW_MS = 90;
const DRAG_STATIONARY_CUTOFF_MS = 48;
const DRAG_MIN_GLIDE_SPEED = 0.06;

function getMonotonicNow(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function isReducedMotionPreferred(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

function normalizeHref(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "/";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function cleanPath(href: string): string {
  return (href.split("?")[0] ?? href).split("#")[0] ?? "/";
}

function normalizeCleanRoute(href: string): string {
  const clean = cleanPath(normalizeHref(href));
  if (clean.length > 1 && clean.endsWith("/")) {
    return clean.slice(0, -1);
  }
  return clean || "/";
}

function isSamePageRoute(hrefA: string, hrefB: string): boolean {
  return normalizeCleanRoute(hrefA) === normalizeCleanRoute(hrefB);
}

function findOpenTabInWindows(
  windows: ReadonlyArray<DeckWindowState>,
  targetHref: string
): { winId: string; tabId: string } | null {
  for (const win of windows) {
    for (const tab of win.tabs) {
      const currentHref = tab.history[tab.historyIndex] ?? "/";
      if (isSamePageRoute(currentHref, targetHref)) {
        return { winId: win.id, tabId: tab.id };
      }
    }
  }
  return null;
}

function promoteAndActivateTab(
  windows: DeckWindowState[],
  winId: string,
  tabId: string,
  nextHref?: string
): DeckWindowState[] {
  const targetWin = windows.find((w) => w.id === winId);
  if (!targetWin) return windows;

  const updatedTabs = nextHref
    ? targetWin.tabs.map((t) => (t.id === tabId ? appendHistoryEntry(t, nextHref) : t))
    : targetWin.tabs;

  let nextActiveId = targetWin.activeTabId;
  let nextSplitId = targetWin.splitTabId;
  let nextFocusedSlot: "primary" | "split" = targetWin.focusedSlot;

  if (targetWin.splitTabId === tabId) {
    nextFocusedSlot = "split";
  } else if (targetWin.activeTabId === tabId) {
    nextFocusedSlot = "primary";
  } else if (targetWin.splitTabId && targetWin.focusedSlot === "split") {
    nextSplitId = tabId;
    nextFocusedSlot = "split";
  } else {
    nextActiveId = tabId;
    nextFocusedSlot = "primary";
  }

  const promoted: DeckWindowState = {
    ...targetWin,
    tabs: updatedTabs,
    activeTabId: nextActiveId,
    splitTabId: nextSplitId,
    focusedSlot: nextFocusedSlot,
    minimized: false,
  };

  return [...windows.filter((w) => w.id !== winId), promoted];
}

function isRouteMatch(currentHref: string, candidateHref: string): boolean {
  const currentClean = cleanPath(currentHref);
  const candidateClean = cleanPath(candidateHref);
  if (candidateClean === "/") return currentClean === "/";
  return currentClean === candidateClean || currentClean.startsWith(`${candidateClean}/`);
}

let idSeq = 0;
function nextDeckId(prefix: "space" | "win" | "tab"): string {
  idSeq += 1;
  return `nya-${prefix}-${Date.now().toString(36)}-${idSeq.toString(36)}`;
}

function appendHistoryEntry(tab: DeckWindowTab, nextHref: string): DeckWindowTab {
  const normalized = normalizeHref(nextHref);
  const current = tab.history[tab.historyIndex];
  if (current === normalized) {
    return tab;
  }
  const base = tab.history.slice(0, tab.historyIndex + 1);
  base.push(normalized);
  const trimmed = base.length > MAX_HISTORY_ENTRIES ? base.slice(base.length - MAX_HISTORY_ENTRIES) : base;
  return {
    ...tab,
    history: trimmed,
    historyIndex: trimmed.length - 1,
  };
}

function safeSetPointerCapture(target: Element, pointerId: number) {
  if (typeof (target as HTMLElement).setPointerCapture === "function") {
    try {
      (target as HTMLElement).setPointerCapture(pointerId);
    } catch {
      /* ignore Synthetic/jsdom pointer capture errors */
    }
  }
}

function safeReleasePointerCapture(target: Element, pointerId: number) {
  if (typeof (target as HTMLElement).releasePointerCapture === "function") {
    try {
      (target as HTMLElement).releasePointerCapture(pointerId);
    } catch {
      /* ignore */
    }
  }
}

function computeCanvasBounds(canvasWidth: number, canvasHeight: number, bottomInset: number): DeckWindowRect {
  const pad = 5;
  const usableW = Math.max(MIN_WIN_WIDTH, canvasWidth - pad * 2);
  const usableH = Math.max(MIN_WIN_HEIGHT, canvasHeight - pad - Math.max(pad, bottomInset));
  return {
    x: pad,
    y: pad,
    width: usableW,
    height: usableH,
  };
}

function clampRectToCanvas(rect: DeckWindowRect, bounds: DeckWindowRect): DeckWindowRect {
  const width = clamp(rect.width, MIN_WIN_WIDTH, bounds.width);
  const height = clamp(rect.height, MIN_WIN_HEIGHT, bounds.height);
  const x = clamp(rect.x, -width + 140, bounds.x + bounds.width - 140);
  const y = clamp(rect.y, bounds.y, bounds.y + bounds.height - 44);
  return { x, y, width, height };
}

function createCascadedRect(index: number, bounds: DeckWindowRect): DeckWindowRect {
  const width = clamp(Math.round(bounds.width * 0.54), 420, Math.min(820, bounds.width));
  const height = clamp(Math.round(bounds.height * 0.8), 320, Math.min(660, bounds.height));
  const step = (index % 6) * 28;
  const baseLeft = bounds.x + Math.round((bounds.width - width) / 2) - 56 + step;
  const baseTop = bounds.y + Math.round((bounds.height - height) / 2) - 36 + step;
  return {
    x: clamp(baseLeft, bounds.x, bounds.x + bounds.width - width),
    y: clamp(baseTop, bounds.y, bounds.y + bounds.height - height),
    width,
    height,
  };
}

const SNAP_PAIR_GAP = 6;

function computeSnapSideRect(
  side: "left" | "right",
  bounds: DeckWindowRect,
  snapSplitRatio = 0.5
): DeckWindowRect {
  const usable = Math.max(MIN_WIN_WIDTH * 2, bounds.width - SNAP_PAIR_GAP);
  const minRatio = clamp(MIN_WIN_WIDTH / Math.max(1, usable), 0.2, 0.5);
  const maxRatio = clamp(1 - MIN_WIN_WIDTH / Math.max(1, usable), 0.5, 0.8);
  const ratio = clamp(snapSplitRatio, minRatio, maxRatio);
  const leftWidth = clamp(
    Math.round(usable * ratio),
    MIN_WIN_WIDTH,
    Math.max(MIN_WIN_WIDTH, bounds.width - SNAP_PAIR_GAP - MIN_WIN_WIDTH)
  );
  if (side === "left") {
    return { x: bounds.x, y: bounds.y, width: leftWidth, height: bounds.height };
  }
  const rightWidth = Math.max(MIN_WIN_WIDTH, bounds.width - SNAP_PAIR_GAP - leftWidth);
  return {
    x: bounds.x + bounds.width - rightWidth,
    y: bounds.y,
    width: rightWidth,
    height: bounds.height,
  };
}

function resolveDisplayedRect(
  win: DeckWindowState,
  bounds: DeckWindowRect,
  maxBounds: DeckWindowRect,
  snapSplitRatio = 0.5
): DeckWindowRect {
  if (win.maximized) {
    return maxBounds;
  }
  if (win.snapped === "left") {
    return computeSnapSideRect("left", bounds, snapSplitRatio);
  }
  if (win.snapped === "right") {
    return computeSnapSideRect("right", bounds, snapSplitRatio);
  }
  return clampRectToCanvas(win, bounds);
}

function sanitizePersistedV2(raw: unknown): PersistedDeckStateV2 | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (record.version !== 2 || !Array.isArray(record.spaces)) return null;

  const spaces: DeckSpaceState[] = [];
  for (const rawSpace of record.spaces) {
    if (!rawSpace || typeof rawSpace !== "object") continue;
    const s = rawSpace as Record<string, unknown>;
    if (typeof s.id !== "string" || typeof s.name !== "string" || !Array.isArray(s.windows)) {
      continue;
    }
    const windows: DeckWindowState[] = [];
    for (const rawWin of s.windows) {
      if (!rawWin || typeof rawWin !== "object") continue;
      const w = rawWin as Record<string, unknown>;
      if (typeof w.id !== "string" || !Array.isArray(w.tabs)) continue;
      const tabs: DeckWindowTab[] = [];
      for (const rawTab of w.tabs) {
        if (!rawTab || typeof rawTab !== "object") continue;
        const t = rawTab as Record<string, unknown>;
        if (typeof t.id !== "string" || !Array.isArray(t.history)) continue;
        const history = t.history.filter((h): h is string => typeof h === "string" && h.trim().length > 0);
        if (history.length === 0) continue;
        const idx =
          typeof t.historyIndex === "number" ? clamp(Math.trunc(t.historyIndex), 0, history.length - 1) : 0;
        tabs.push({ id: t.id, history, historyIndex: idx });
      }
      if (tabs.length === 0) continue;
      const activeTabId =
        typeof w.activeTabId === "string" && tabs.some((t) => t.id === w.activeTabId)
          ? w.activeTabId
          : tabs[0]!.id;
      const splitTabId =
        typeof w.splitTabId === "string" &&
        w.splitTabId !== activeTabId &&
        tabs.some((t) => t.id === w.splitTabId)
          ? w.splitTabId
          : null;
      const splitRatio =
        typeof w.splitRatio === "number" && Number.isFinite(w.splitRatio)
          ? clamp(w.splitRatio, 0.25, 0.75)
          : 0.5;
      const snapped: DeckSnapSide = w.snapped === "left" || w.snapped === "right" ? w.snapped : null;
      windows.push({
        id: w.id,
        tabs,
        activeTabId,
        splitTabId,
        splitRatio,
        focusedSlot: w.focusedSlot === "split" && splitTabId ? "split" : "primary",
        x: typeof w.x === "number" && Number.isFinite(w.x) ? w.x : 80,
        y: typeof w.y === "number" && Number.isFinite(w.y) ? w.y : 24,
        width: typeof w.width === "number" && Number.isFinite(w.width) ? w.width : 640,
        height: typeof w.height === "number" && Number.isFinite(w.height) ? w.height : 480,
        minimized: Boolean(w.minimized),
        maximized: Boolean(w.maximized),
        snapped,
      });
    }
    const snapSplitRatio =
      typeof s.snapSplitRatio === "number" && Number.isFinite(s.snapSplitRatio)
        ? clamp(s.snapSplitRatio, 0.2, 0.8)
        : 0.5;
    spaces.push({
      id: s.id,
      name: s.name.trim() || "Space",
      windows,
      snapSplitRatio,
    });
  }

  if (spaces.length === 0) return null;
  const activeSpaceId =
    typeof record.activeSpaceId === "string" && spaces.some((s) => s.id === record.activeSpaceId)
      ? record.activeSpaceId
      : spaces[0]!.id;
  return { version: 2, spaces, activeSpaceId };
}

const RESIZE_HANDLES: ReadonlyArray<{
  dir: ResizeDirection;
  className: string;
}> = [
  { dir: "n", className: "inset-x-3 -top-1 h-2 nya-cursor-ns" },
  { dir: "s", className: "inset-x-3 -bottom-1 h-2 nya-cursor-ns" },
  { dir: "w", className: "inset-y-3 -left-1 w-2 nya-cursor-ew" },
  { dir: "e", className: "inset-y-3 -right-1 w-2 nya-cursor-ew" },
  { dir: "nw", className: "-left-1 -top-1 h-3.5 w-3.5 nya-cursor-nwse" },
  { dir: "ne", className: "-right-1 -top-1 h-3.5 w-3.5 nya-cursor-nesw" },
  { dir: "sw", className: "-bottom-1 -left-1 h-3.5 w-3.5 nya-cursor-nesw" },
  { dir: "se", className: "-bottom-1 -right-1 h-3.5 w-3.5 nya-cursor-nwse" },
];

interface TabRoutePopoverProps {
  anchorRect: DOMRect;
  value: string;
  ariaLabel: string;
  options: ReadonlyArray<SelectMenuOption<string>>;
  onSelect: (nextHref: string) => void;
  onClose: () => void;
  triggerEl: HTMLElement | null;
}

function TabRoutePopover({
  anchorRect,
  value,
  ariaLabel,
  options,
  onSelect,
  onClose,
  triggerEl,
}: TabRoutePopoverProps): React.ReactElement | null {
  const [query, setQuery] = React.useState("");
  const menuRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const showSearch = options.length > 6;

  const filtered = React.useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return options;
    return options.filter((opt) => {
      const text = [
        opt.value,
        typeof opt.label === "string" || typeof opt.label === "number" ? String(opt.label) : "",
        typeof opt.description === "string" || typeof opt.description === "number" ? String(opt.description) : "",
        opt.keywords ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return text.includes(trimmed);
    });
  }, [options, query]);

  React.useEffect(() => {
    if (showSearch) {
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (triggerEl?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const onResize = () => onClose();
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };
  }, [onClose, showSearch, triggerEl]);

  if (typeof document === "undefined") return null;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const menuW = Math.min(272, vw - 24);
  const left = Math.max(12, Math.min(anchorRect.left, vw - menuW - 12));
  const spaceBelow = vh - anchorRect.bottom;
  const openUp = spaceBelow < 240 && anchorRect.top > spaceBelow;
  const style: React.CSSProperties = openUp
    ? { left: `${left}px`, bottom: `${Math.max(12, vh - anchorRect.top + 6)}px`, width: `${menuW}px` }
    : { left: `${left}px`, top: `${Math.min(vh - 60, anchorRect.bottom + 6)}px`, width: `${menuW}px` };

  return createPortal(
    <div
      ref={menuRef}
      role="listbox"
      aria-label={ariaLabel}
      style={style}
      onPointerDown={(event) => event.stopPropagation()}
      className="nya-glass-float animate-nya-pop-in text-popover-foreground fixed z-[130] overflow-hidden rounded-xl p-1.5"
    >
      {showSearch && (
        <div className="border-border/70 mb-1 border-b px-1.5 pb-1.5">
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={ariaLabel}
            className="nya-raw-input text-foreground placeholder:text-muted-foreground h-7 w-full rounded-md bg-muted/45 px-2 text-xs outline-none"
          />
        </div>
      )}
      <div className="nya-deck-scroll max-h-64 space-y-0.5 overflow-y-auto">
        {filtered.length === 0 ? (
          <div className="text-muted-foreground px-2.5 py-4 text-center text-xs">—</div>
        ) : (
          filtered.map((opt) => {
            const selected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={selected}
                disabled={opt.disabled}
                onClick={() => {
                  onSelect(opt.value);
                  onClose();
                }}
                className={cn(
                  "focus-ring flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors disabled:opacity-45",
                  selected
                    ? "bg-primary/14 text-primary font-medium"
                    : "text-foreground hover:bg-muted/70"
                )}
              >
                {opt.icon && <span className={cn("shrink-0", selected ? "text-primary" : "text-muted-foreground")}>{opt.icon}</span>}
                <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                {selected && (
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.4">
                    <path d="M20 6 9 17l-5-5" />
                  </svg>
                )}
              </button>
            );
          })
        )}
      </div>
    </div>,
    document.body
  ) as unknown as React.ReactElement;
}

interface WindowSubPaneProps {
  tab: DeckWindowTab;
  isSplitMode: boolean;
  isSlotFocused: boolean;
  onFocusSlot: () => void;
  onInternalHrefChange: (nextHref: string) => void;
  renderContent: (paneId: string, href: string, onHrefChange: (next: string) => void) => React.ReactNode;
}

function WindowSubPane({
  tab,
  isSplitMode,
  isSlotFocused,
  onFocusSlot,
  onInternalHrefChange,
  renderContent,
}: WindowSubPaneProps) {
  const currentHref = tab.history[tab.historyIndex] ?? "/";

  return (
    <div
      onPointerDownCapture={onFocusSlot}
      className={cn(
        "flex h-full min-h-0 min-w-0 flex-1 flex-col",
        isSplitMode && "border-t-2 transition-colors",
        isSplitMode && (isSlotFocused ? "border-t-primary" : "border-t-transparent")
      )}
    >
      <div className="nya-deck-scroll nya-wt-pane-body bg-card relative z-10 min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div className="nya-deck-pane min-h-full w-full">
          {renderContent(tab.id, currentHref, onInternalHrefChange)}
        </div>
      </div>
    </div>
  );
}

interface FloatingWindowCardProps {
  win: DeckWindowState;
  bounds: DeckWindowRect;
  maxBounds: DeckWindowRect;
  snapSplitRatio: number;
  isCoupledResizing: boolean;
  isPairedSnap: boolean;
  hasMultipleWindows: boolean;
  enterFrom: DeckEnterDirection;
  attentionTick: number;
  canvasRectGetter: () => DOMRect | null;
  zIndex: number;
  isFocused: boolean;
  routeOptions: ReadonlyArray<SelectMenuOption<string>>;
  resolveMatchedItem: (href: string) => AppShellNavItem | undefined;
  labels: Required<DeckWorkspaceLabels>;
  onFocus: () => void;
  onAddTab: () => void;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onDetachTab: (tabId: string) => void;
  onToggleSplit: () => void;
  onSelectTabRoute: (tabId: string, nextHref: string) => void;
  onInternalTabHrefChange: (tabId: string, nextHref: string) => void;
  onStepTabHistory: (tabId: string, delta: -1 | 1) => void;
  onMinimize: () => void;
  onToggleMaximize: () => void;
  onClose: () => void;
  onUpdateWindow: (updater: (prev: DeckWindowState) => DeckWindowState) => void;
  onCoupledSnapRatioChange: (nextRatio: number) => void;
  onCoupledSnapResizeActiveChange: (active: boolean) => void;
  onSnapPreviewChange: (mode: SnapPreviewMode) => void;
  renderContent: (paneId: string, href: string, onHrefChange: (next: string) => void) => React.ReactNode;
}

function FloatingWindowCard({
  win,
  bounds,
  maxBounds,
  snapSplitRatio,
  isCoupledResizing,
  isPairedSnap,
  hasMultipleWindows,
  enterFrom,
  attentionTick,
  canvasRectGetter,
  zIndex,
  isFocused,
  routeOptions,
  resolveMatchedItem,
  labels,
  onFocus,
  onAddTab,
  onSelectTab,
  onCloseTab,
  onDetachTab,
  onToggleSplit,
  onSelectTabRoute,
  onInternalTabHrefChange,
  onStepTabHistory,
  onMinimize,
  onToggleMaximize,
  onClose,
  onUpdateWindow,
  onCoupledSnapRatioChange,
  onCoupledSnapResizeActiveChange,
  onSnapPreviewChange,
  renderContent,
}: FloatingWindowCardProps) {
  const [interacting, setInteracting] = React.useState(false);
  const [titleDragging, setTitleDragging] = React.useState(false);
  const [coasting, setCoasting] = React.useState(false);
  const [hasEntered, setHasEntered] = React.useState(false);
  const [routeMenu, setRouteMenu] = React.useState<{
    rect: DOMRect;
    triggerEl: HTMLElement;
  } | null>(null);
  const sectionRef = React.useRef<HTMLElement>(null);
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const visualCardRef = React.useRef<HTMLDivElement>(null);

  const latestBoundsRef = React.useRef(bounds);
  latestBoundsRef.current = bounds;
  const latestOnUpdateWindowRef = React.useRef(onUpdateWindow);
  latestOnUpdateWindowRef.current = onUpdateWindow;

  const physicsRef = React.useRef<{
    mode: "idle" | "dragging" | "coasting";
    rafId: number | null;
    renderX: number;
    renderY: number;
    targetX: number;
    targetY: number;
    width: number;
    height: number;
    tauCoast: number;
    lastFrameTime: number;
    samples: Array<{ t: number; x: number; y: number }>;
  }>({
    mode: "idle",
    rafId: null,
    renderX: 0,
    renderY: 0,
    targetX: 0,
    targetY: 0,
    width: 0,
    height: 0,
    tauCoast: DRAG_COAST_TAU_MS,
    lastFrameTime: 0,
    samples: [],
  });

  const cancelPhysicsRaf = React.useCallback(() => {
    const phys = physicsRef.current;
    if (phys.rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(phys.rafId);
      phys.rafId = null;
    }
  }, []);

  const stepPhysicsFrame = React.useCallback(() => {
    const phys = physicsRef.current;
    phys.rafId = null;
    if (phys.mode === "idle") return;

    const now = getMonotonicNow();
    const dt = clamp(now - phys.lastFrameTime, 1, 48);
    phys.lastFrameTime = now;

    const tau = phys.mode === "dragging" ? DRAG_FOLLOW_TAU_MS : phys.tauCoast;
    const alpha = 1 - Math.exp(-dt / tau);
    phys.renderX += (phys.targetX - phys.renderX) * alpha;
    phys.renderY += (phys.targetY - phys.renderY) * alpha;

    const rem = Math.hypot(phys.targetX - phys.renderX, phys.targetY - phys.renderY);

    if (phys.mode === "coasting" && rem < 0.35) {
      phys.renderX = phys.targetX;
      phys.renderY = phys.targetY;
      phys.mode = "idle";
      const finalX = Math.round(phys.targetX);
      const finalY = Math.round(phys.targetY);
      if (sectionRef.current) {
        sectionRef.current.style.transform = `translate3d(${finalX}px, ${finalY}px, 0)`;
      }
      setCoasting(false);
      latestOnUpdateWindowRef.current((prev) => ({
        ...prev,
        x: finalX,
        y: finalY,
        maximized: false,
        snapped: null,
        restoreRect: undefined,
      }));
      return;
    }

    if (sectionRef.current) {
      sectionRef.current.style.transform = `translate3d(${phys.renderX.toFixed(2)}px, ${phys.renderY.toFixed(2)}px, 0)`;
    }

    if (rem > 0.08 && typeof requestAnimationFrame === "function") {
      phys.rafId = requestAnimationFrame(stepPhysicsFrame);
    }
  }, []);

  const ensurePhysicsLoop = React.useCallback(() => {
    const phys = physicsRef.current;
    if (phys.rafId === null && typeof requestAnimationFrame === "function") {
      phys.lastFrameTime = getMonotonicNow();
      phys.rafId = requestAnimationFrame(stepPhysicsFrame);
    }
  }, [stepPhysicsFrame]);

  React.useEffect(() => {
    const phys = physicsRef.current;
    return () => {
      cancelPhysicsRaf();
      if (phys.mode !== "idle") {
        const flushX = Math.round(phys.targetX);
        const flushY = Math.round(phys.targetY);
        phys.mode = "idle";
        latestOnUpdateWindowRef.current((prev) => ({
          ...prev,
          x: flushX,
          y: flushY,
          maximized: false,
          snapped: null,
          restoreRect: undefined,
        }));
      }
    };
  }, [cancelPhysicsRaf]);

  React.useEffect(() => {
    if ((win.maximized || win.snapped !== null) && physicsRef.current.mode === "coasting") {
      cancelPhysicsRaf();
      physicsRef.current.mode = "idle";
      setCoasting(false);
    }
  }, [cancelPhysicsRaf, win.maximized, win.snapped]);

  React.useEffect(() => {
    if (!attentionTick) return;
    const el = visualCardRef.current;
    if (!el || typeof el.animate !== "function") return;
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const baseShadow = typeof window !== "undefined" ? window.getComputedStyle(el).boxShadow : "none";

    if (reduced) {
      el.animate([{ boxShadow: "0 0 0 4px hsl(var(--primary) / 0.55)" }, { boxShadow: baseShadow }], {
        duration: 420,
        easing: "ease-out",
      });
      return;
    }

    el.animate(
      [
        {
          transform: "translate3d(0, 0, 0) scale(1)",
          boxShadow: baseShadow,
        },
        {
          transform: "translate3d(-10px, 0, 0) scale(1.018)",
          boxShadow: "0 0 0 3.5px hsl(var(--primary) / 0.65), 0 28px 74px -10px hsl(var(--primary) / 0.48)",
          offset: 0.16,
        },
        {
          transform: "translate3d(9px, 0, 0) scale(1.016)",
          offset: 0.33,
        },
        {
          transform: "translate3d(-6.5px, 0, 0) scale(1.01)",
          offset: 0.5,
        },
        {
          transform: "translate3d(4.5px, 0, 0) scale(1.005)",
          offset: 0.68,
        },
        {
          transform: "translate3d(-2px, 0, 0) scale(1.002)",
          offset: 0.84,
        },
        {
          transform: "translate3d(0, 0, 0) scale(1)",
          boxShadow: baseShadow,
        },
      ],
      { duration: 540, easing: "cubic-bezier(0.25, 0.8, 0.25, 1)" }
    );
  }, [attentionTick]);

  const dragSessionRef = React.useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    width: number;
    height: number;
    detached: boolean;
    snapMode: SnapPreviewMode;
    preDragRestoreRect: DeckWindowRect;
  } | null>(null);

  const resizeSessionRef = React.useRef<{
    pointerId: number;
    dir: ResizeDirection;
    startClientX: number;
    startClientY: number;
    startRect: DeckWindowRect;
    coupledSnapSeam: boolean;
  } | null>(null);

  const splitResizeRef = React.useRef<{
    pointerId: number;
  } | null>(null);

  const displayed = resolveDisplayedRect(win, bounds, maxBounds, snapSplitRatio);
  const primaryTab = win.tabs.find((t) => t.id === win.activeTabId) ?? win.tabs[0]!;
  const splitTab =
    win.splitTabId && win.splitTabId !== primaryTab.id
      ? (win.tabs.find((t) => t.id === win.splitTabId) ?? null)
      : null;
  const isSplitMode = splitTab !== null;

  const primaryHref = primaryTab.history[primaryTab.historyIndex] ?? "/";
  const primaryTitle = resolveMatchedItem(primaryHref)?.label ?? primaryHref;
  const activeNavTab = isSplitMode && win.focusedSlot === "split" && splitTab ? splitTab : primaryTab;
  const activeNavHref = activeNavTab.history[activeNavTab.historyIndex] ?? "/";
  const activeNavMatchedHref = resolveMatchedItem(activeNavHref)?.href ?? cleanPath(activeNavHref);
  const canGoBack = activeNavTab.historyIndex > 0;
  const canGoForward = activeNavTab.historyIndex < activeNavTab.history.length - 1;
  const canDetachTab = win.tabs.length > 1;

  React.useLayoutEffect(() => {
    const el = sectionRef.current;
    if (!el) return;
    const phys = physicsRef.current;
    if (phys.mode !== "idle") {
      el.style.transform = `translate3d(${phys.renderX.toFixed(2)}px, ${phys.renderY.toFixed(2)}px, 0)`;
    } else {
      el.style.transform = `translate3d(${displayed.x}px, ${displayed.y}px, 0)`;
    }
  });

  const handleTitlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    setRouteMenu(null);
    onFocus();
    setHasEntered(true);
    const currentDisplayed = resolveDisplayedRect(win, bounds, maxBounds, snapSplitRatio);
    const phys = physicsRef.current;
    const wasCoasting = phys.mode !== "idle";
    cancelPhysicsRaf();
    if (wasCoasting) {
      setCoasting(false);
    }

    const liveX = wasCoasting ? phys.renderX : currentDisplayed.x;
    const liveY = wasCoasting ? phys.renderY : currentDisplayed.y;
    const restoreBase = win.restoreRect ?? {
      x: Math.round(liveX),
      y: Math.round(liveY),
      width: win.width,
      height: win.height,
    };
    const wasDockedOrMax = win.maximized || win.snapped !== null;
    const nextWidth = wasDockedOrMax ? restoreBase.width : currentDisplayed.width;
    const nextHeight = wasDockedOrMax ? restoreBase.height : currentDisplayed.height;
    const now = getMonotonicNow();

    dragSessionRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: liveX,
      originY: liveY,
      width: nextWidth,
      height: nextHeight,
      detached: !wasDockedOrMax,
      snapMode: null,
      preDragRestoreRect: restoreBase,
    };

    if (!wasDockedOrMax) {
      phys.mode = "dragging";
      phys.renderX = liveX;
      phys.renderY = liveY;
      phys.targetX = liveX;
      phys.targetY = liveY;
      phys.width = nextWidth;
      phys.height = nextHeight;
      phys.lastFrameTime = now;
      phys.samples = [{ t: now, x: liveX, y: liveY }];
      setTitleDragging(true);
    }

    setInteracting(true);
    safeSetPointerCapture(event.currentTarget, event.pointerId);
  };

  const handleTitlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const dx = event.clientX - session.startClientX;
    const dy = event.clientY - session.startClientY;
    const canvasRect = canvasRectGetter();
    const now = getMonotonicNow();
    const phys = physicsRef.current;

    let justDetached = false;
    if (!session.detached) {
      if (Math.hypot(dx, dy) < 6) return;
      session.detached = true;
      justDetached = true;
      const currentDisplayed = resolveDisplayedRect(win, bounds, maxBounds, snapSplitRatio);
      const pointerInCanvasX = canvasRect
        ? event.clientX - canvasRect.left
        : currentDisplayed.x + currentDisplayed.width / 2;
      const pointerInCanvasY = canvasRect ? event.clientY - canvasRect.top : bounds.y + 16;
      const ratio = clamp(
        (pointerInCanvasX - currentDisplayed.x) / Math.max(1, currentDisplayed.width),
        0.15,
        0.85
      );
      session.originX = Math.round(pointerInCanvasX - session.width * ratio - dx);
      session.originY = Math.round(Math.max(bounds.y, pointerInCanvasY - 18) - dy);
    }

    let snapMode: SnapPreviewMode = null;
    if (canvasRect) {
      const localX = event.clientX - canvasRect.left;
      const localY = event.clientY - canvasRect.top;
      if (localX <= 20) {
        snapMode = "left";
      } else if (localX >= canvasRect.width - 20) {
        snapMode = "right";
      } else if (localY <= 14) {
        snapMode = "maximize";
      }
    }
    if (session.snapMode !== snapMode) {
      session.snapMode = snapMode;
      onSnapPreviewChange(snapMode);
    }

    const clamped = clampRectToCanvas(
      {
        x: session.originX + dx,
        y: session.originY + dy,
        width: session.width,
        height: session.height,
      },
      bounds
    );

    if (isReducedMotionPreferred() || typeof requestAnimationFrame !== "function") {
      phys.mode = "idle";
      onUpdateWindow((prev) => ({
        ...prev,
        ...clamped,
        maximized: false,
        snapped: null,
        restoreRect: undefined,
      }));
      return;
    }

    if (justDetached) {
      phys.mode = "dragging";
      phys.renderX = clamped.x;
      phys.renderY = clamped.y;
      phys.targetX = clamped.x;
      phys.targetY = clamped.y;
      phys.width = clamped.width;
      phys.height = clamped.height;
      phys.lastFrameTime = now;
      phys.samples = [{ t: now, x: clamped.x, y: clamped.y }];
      setTitleDragging(true);
      onUpdateWindow((prev) => ({
        ...prev,
        ...clamped,
        maximized: false,
        snapped: null,
        restoreRect: undefined,
      }));
      return;
    }

    phys.mode = "dragging";
    phys.targetX = clamped.x;
    phys.targetY = clamped.y;
    phys.width = clamped.width;
    phys.height = clamped.height;

    const cutoff = now - DRAG_VELOCITY_WINDOW_MS;
    const trimmed = phys.samples.filter((s) => s.t >= cutoff);
    trimmed.push({ t: now, x: clamped.x, y: clamped.y });
    phys.samples = trimmed;

    ensurePhysicsLoop();
  };

  const finishTitleDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const isCancel = event.type === "pointercancel";
    dragSessionRef.current = null;
    setInteracting(false);
    setTitleDragging(false);
    onSnapPreviewChange(null);
    safeReleasePointerCapture(event.currentTarget, event.pointerId);

    const phys = physicsRef.current;

    if (!session.detached) {
      cancelPhysicsRaf();
      phys.mode = "idle";
      return;
    }

    if (!isCancel && session.snapMode === "maximize") {
      cancelPhysicsRaf();
      phys.mode = "idle";
      setCoasting(false);
      onUpdateWindow((prev) => ({
        ...prev,
        restoreRect: session.preDragRestoreRect,
        maximized: true,
        snapped: null,
      }));
      return;
    }

    if (!isCancel && (session.snapMode === "left" || session.snapMode === "right")) {
      const side = session.snapMode;
      cancelPhysicsRaf();
      phys.mode = "idle";
      setCoasting(false);
      onUpdateWindow((prev) => ({
        ...prev,
        restoreRect: session.preDragRestoreRect,
        maximized: false,
        snapped: side,
      }));
      return;
    }

    if (
      isCancel ||
      isReducedMotionPreferred() ||
      typeof requestAnimationFrame !== "function" ||
      phys.mode === "idle"
    ) {
      cancelPhysicsRaf();
      const settleX = Math.round(isCancel ? phys.renderX : phys.targetX);
      const settleY = Math.round(isCancel ? phys.renderY : phys.targetY);
      if (phys.mode !== "idle") {
        phys.mode = "idle";
        setCoasting(false);
        onUpdateWindow((prev) => ({
          ...prev,
          x: settleX,
          y: settleY,
          maximized: false,
          snapped: null,
          restoreRect: undefined,
        }));
      }
      return;
    }

    const now = getMonotonicNow();
    let vx = 0;
    let vy = 0;
    const recent = phys.samples.filter((s) => now - s.t <= DRAG_VELOCITY_WINDOW_MS);
    const latest = recent[recent.length - 1];
    if (latest && now - latest.t <= DRAG_STATIONARY_CUTOFF_MS && recent.length >= 2) {
      const earliest = recent[0]!;
      const dt = latest.t - earliest.t;
      if (dt >= 6) {
        vx = (latest.x - earliest.x) / dt;
        vy = (latest.y - earliest.y) / dt;
      }
    }

    const speed = Math.hypot(vx, vy);
    if (speed >= DRAG_MIN_GLIDE_SPEED) {
      const rawDx = vx * DRAG_INERTIA_HORIZON_MS;
      const rawDy = vy * DRAG_INERTIA_HORIZON_MS;
      const rawDist = Math.hypot(rawDx, rawDy);
      const cappedDist = DRAG_MAX_GLIDE_PX * Math.tanh(rawDist / DRAG_MAX_GLIDE_PX);
      const scale = rawDist > 0 ? cappedDist / rawDist : 0;
      const projected = clampRectToCanvas(
        {
          x: phys.targetX + rawDx * scale,
          y: phys.targetY + rawDy * scale,
          width: phys.width,
          height: phys.height,
        },
        latestBoundsRef.current
      );
      phys.targetX = projected.x;
      phys.targetY = projected.y;
    }

    const rem = Math.hypot(phys.targetX - phys.renderX, phys.targetY - phys.renderY);
    if (rem < 0.4) {
      cancelPhysicsRaf();
      phys.mode = "idle";
      setCoasting(false);
      const finalX = Math.round(phys.targetX);
      const finalY = Math.round(phys.targetY);
      onUpdateWindow((prev) => ({
        ...prev,
        x: finalX,
        y: finalY,
        maximized: false,
        snapped: null,
        restoreRect: undefined,
      }));
      return;
    }

    phys.mode = "coasting";
    phys.tauCoast = speed >= DRAG_MIN_GLIDE_SPEED ? DRAG_COAST_TAU_MS : DRAG_SETTLE_TAU_MS;
    setCoasting(true);
    ensurePhysicsLoop();
  };

  const startResize = (dir: ResizeDirection) => (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || win.maximized) return;
    event.stopPropagation();
    onFocus();
    setHasEntered(true);
    const phys = physicsRef.current;
    let baseRect = resolveDisplayedRect(win, bounds, maxBounds, snapSplitRatio);
    if (phys.mode !== "idle") {
      cancelPhysicsRaf();
      const liveX = Math.round(phys.renderX);
      const liveY = Math.round(phys.renderY);
      phys.mode = "idle";
      setCoasting(false);
      baseRect = { ...baseRect, x: liveX, y: liveY };
      onUpdateWindow((prev) => ({
        ...prev,
        x: liveX,
        y: liveY,
        maximized: false,
        snapped: null,
        restoreRect: undefined,
      }));
    }
    const coupledSnapSeam =
      isPairedSnap && ((win.snapped === "left" && dir === "e") || (win.snapped === "right" && dir === "w"));
    resizeSessionRef.current = {
      pointerId: event.pointerId,
      dir,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startRect: baseRect,
      coupledSnapSeam,
    };
    setInteracting(true);
    if (coupledSnapSeam) {
      onCoupledSnapResizeActiveChange(true);
    }
    safeSetPointerCapture(event.currentTarget, event.pointerId);
  };

  const moveResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const session = resizeSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;

    if (session.coupledSnapSeam) {
      const canvasRect = canvasRectGetter();
      const usable = Math.max(MIN_WIN_WIDTH * 2, bounds.width - SNAP_PAIR_GAP);
      if (canvasRect) {
        const localX = event.clientX - canvasRect.left - bounds.x;
        const nextRatio = (localX - SNAP_PAIR_GAP / 2) / Math.max(1, usable);
        onCoupledSnapRatioChange(nextRatio);
      } else {
        const dx = event.clientX - session.startClientX;
        const nextLeftW =
          win.snapped === "left"
            ? session.startRect.width + dx
            : bounds.width - SNAP_PAIR_GAP - (session.startRect.width - dx);
        onCoupledSnapRatioChange(nextLeftW / Math.max(1, usable));
      }
      return;
    }

    const dx = event.clientX - session.startClientX;
    const dy = event.clientY - session.startClientY;
    let { x, y, width, height } = session.startRect;

    if (session.dir.includes("e")) {
      width = clamp(session.startRect.width + dx, MIN_WIN_WIDTH, bounds.x + bounds.width - x);
    }
    if (session.dir.includes("s")) {
      height = clamp(session.startRect.height + dy, MIN_WIN_HEIGHT, bounds.y + bounds.height - y + 20);
    }
    if (session.dir.includes("w")) {
      const rightEdge = session.startRect.x + session.startRect.width;
      const nextX = clamp(session.startRect.x + dx, 4, rightEdge - MIN_WIN_WIDTH);
      width = rightEdge - nextX;
      x = nextX;
    }
    if (session.dir.includes("n")) {
      const bottomEdge = session.startRect.y + session.startRect.height;
      const nextY = clamp(session.startRect.y + dy, bounds.y, bottomEdge - MIN_WIN_HEIGHT);
      height = bottomEdge - nextY;
      y = nextY;
    }

    onUpdateWindow((prev) => ({
      ...prev,
      x,
      y,
      width,
      height,
      snapped: null,
      maximized: false,
    }));
  };

  const endResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const session = resizeSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const wasCoupled = session.coupledSnapSeam;
    resizeSessionRef.current = null;
    setInteracting(false);
    if (wasCoupled) {
      onCoupledSnapResizeActiveChange(false);
    }
    safeReleasePointerCapture(event.currentTarget, event.pointerId);
  };

  const winEnterClass =
    enterFrom === "left"
      ? "nya-win-enter-left"
      : enterFrom === "top"
        ? "nya-win-enter-top"
        : "nya-win-enter-bottom";

  return (
    <section
      ref={sectionRef}
      aria-label={primaryTitle}
      data-attention-tick={attentionTick}
      data-coasting={coasting ? "true" : "false"}
      onPointerDownCapture={onFocus}
      style={{
        zIndex,
        width: `${displayed.width}px`,
        height: `${displayed.height}px`,
        transform: `translate3d(${displayed.x}px, ${displayed.y}px, 0)`,
        willChange: interacting || coasting ? "transform" : undefined,
      }}
      className={cn(
        "pointer-events-auto absolute left-0 top-0",
        interacting || coasting || isCoupledResizing
          ? "select-none transition-none"
          : "transition-[transform,width,height] duration-300 ease-[cubic-bezier(.16,1,.3,1)]"
      )}
    >
      <div
        ref={visualCardRef}
        data-focused={isFocused ? "true" : "false"}
        data-dragging={titleDragging ? "true" : "false"}
        data-maximized={win.maximized ? "true" : "false"}
        data-snap-pair={isPairedSnap ? "true" : "false"}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget) {
            setHasEntered(true);
          }
        }}
        className={cn(
          "nya-deck-win group/win flex h-full w-full flex-col border backdrop-blur-2xl",
          win.maximized ? "rounded-xl" : "rounded-2xl",
          !hasEntered && winEnterClass
        )}
      >
        {/* Non-blocking scrim overlay on unfocused background windows */}
        {hasMultipleWindows && (
          <div
            aria-hidden="true"
            data-snap-pair={isPairedSnap ? "true" : "false"}
            className={cn(
              "nya-deck-win-scrim pointer-events-none absolute inset-0 z-[25] transition-opacity duration-200",
              win.maximized ? "rounded-xl" : "rounded-2xl",
              isFocused ? "opacity-0" : "opacity-100 group-hover/win:opacity-55"
            )}
          />
        )}
        {!win.maximized &&
          RESIZE_HANDLES.map((handle) => (
            <div
              key={handle.dir}
              aria-hidden="true"
              onPointerDown={startResize(handle.dir)}
              onPointerMove={moveResize}
              onPointerUp={endResize}
              onPointerCancel={endResize}
              className={cn("absolute z-30", handle.className)}
            />
          ))}

        {/* Windows Terminal–Style Single-Row Titlebar + Multi-Tab Bar */}
        <header
          onPointerDown={handleTitlePointerDown}
          onPointerMove={handleTitlePointerMove}
          onPointerUp={finishTitleDrag}
          onPointerCancel={finishTitleDrag}
          onDoubleClick={onToggleMaximize}
          data-focused={isFocused ? "true" : "false"}
          className={cn(
            "nya-wt-titlebar nya-cursor-drag group/titlebar relative z-20 flex h-10 shrink-0 select-none items-end gap-1 border-b pl-2 pr-1.5 transition-colors",
            win.maximized ? "rounded-t-xl" : "rounded-t-2xl",
            titleDragging && "nya-cursor-dragging",
            isFocused
              ? "border-border/75 from-primary/[0.09] via-muted/85 to-muted/75 dark:from-primary/[0.16] dark:via-background/90 dark:to-background/80 bg-gradient-to-r"
              : "border-border/65 bg-muted/70 dark:bg-background/70 opacity-90"
          )}
        >
          {/* Leftmost: History Back / Forward */}
          <div
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            className="mb-[3px] flex shrink-0 cursor-default items-center gap-0.5"
          >
            <button
              type="button"
              disabled={!canGoBack}
              onClick={() => onStepTabHistory(activeNavTab.id, -1)}
              aria-label={labels.backHistory}
              title={labels.backHistory}
              className="focus-ring text-muted-foreground hover:bg-background/75 hover:text-foreground grid h-7 w-7 shrink-0 place-items-center rounded-lg transition-colors disabled:pointer-events-none disabled:opacity-35"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-3.5 w-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
              >
                <path d="m15 18-6-6 6-6" />
              </svg>
            </button>
            <button
              type="button"
              disabled={!canGoForward}
              onClick={() => onStepTabHistory(activeNavTab.id, 1)}
              aria-label={labels.forwardHistory}
              title={labels.forwardHistory}
              className="focus-ring text-muted-foreground hover:bg-background/75 hover:text-foreground grid h-7 w-7 shrink-0 place-items-center rounded-lg transition-colors disabled:pointer-events-none disabled:opacity-35"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-3.5 w-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
              >
                <path d="m9 18 6-6-6-6" />
              </svg>
            </button>
            <span aria-hidden="true" className="ml-0.5 h-4 w-px shrink-0 bg-border/75" />
          </div>

          {/* Windows Terminal Integrated Tab Strip + New Tab Button */}
          <div
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            className="flex min-w-0 cursor-default items-end"
          >
            <div className="nya-deck-scroll -mb-px flex min-w-0 items-end overflow-x-auto px-2 pt-1.5">
              {win.tabs.map((tab, tabIdx) => {
                const href = tab.history[tab.historyIndex] ?? "/";
                const item = resolveMatchedItem(href);
                const isPrimary = tab.id === primaryTab.id;
                const isSplitRight = splitTab?.id === tab.id;
                const isFocusedTab = isSplitMode
                  ? win.focusedSlot === "split"
                    ? isSplitRight
                    : isPrimary
                  : isPrimary;
                const isPairedSplit = isSplitMode && !isFocusedTab && (isPrimary || isSplitRight);
                const nextTab = win.tabs[tabIdx + 1];
                const nextIsFocused =
                  nextTab !== undefined &&
                  (isSplitMode
                    ? win.focusedSlot === "split"
                      ? splitTab?.id === nextTab.id
                      : primaryTab.id === nextTab.id
                    : primaryTab.id === nextTab.id);
                const showDivider = nextTab !== undefined && !isFocusedTab && !nextIsFocused;

                return (
                  <React.Fragment key={tab.id}>
                    <div
                      data-wt-tab="true"
                      data-active={isFocusedTab ? "true" : "false"}
                      className={cn(
                        "group/tab relative inline-flex h-[34px] shrink-0 items-center gap-1 rounded-t-[10px] border border-b-0 pl-2.5 pr-1.5 text-xs font-medium transition-colors",
                        isFocusedTab
                          ? "nya-wt-tab-active z-10 border-border/75 bg-card text-foreground"
                          : isPairedSplit
                            ? "border-primary/30 bg-primary/10 text-primary"
                            : "border-transparent text-muted-foreground hover:bg-background/50 hover:text-foreground"
                      )}
                    >
                      <button
                        type="button"
                        title={item?.label ?? href}
                        onClick={() => {
                          setRouteMenu(null);
                          if (isSplitMode && isSplitRight) {
                            onUpdateWindow((prev) =>
                              prev.focusedSlot === "split" ? prev : { ...prev, focusedSlot: "split" }
                            );
                          } else if (isSplitMode && isPrimary) {
                            onUpdateWindow((prev) =>
                              prev.focusedSlot === "primary" ? prev : { ...prev, focusedSlot: "primary" }
                            );
                          } else if (!isFocusedTab) {
                            onSelectTab(tab.id);
                          }
                        }}
                        className="focus-ring inline-flex min-w-0 items-center gap-1.5 rounded py-0.5"
                      >
                        {item?.icon && (
                          <span className={cn("shrink-0 [&>svg]:h-3.5 [&>svg]:w-3.5", isFocusedTab || isPairedSplit ? "text-primary" : "opacity-80")}>
                            {item.icon}
                          </span>
                        )}
                        <span className="max-w-[9rem] truncate">{item?.label ?? href}</span>
                        {isSplitMode && (isPrimary || isSplitRight) && (
                          <span className="bg-primary/15 text-primary rounded px-1 font-mono text-[9px] leading-tight">
                            {isPrimary ? "L" : "R"}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label={`${labels.closeTab}: ${item?.label ?? href}`}
                        onClick={() => {
                          setRouteMenu(null);
                          onCloseTab(tab.id);
                        }}
                        className="text-muted-foreground hover:bg-muted/90 hover:text-foreground grid h-5 w-5 place-items-center rounded-md text-xs leading-none transition-colors"
                      >
                        ×
                      </button>
                    </div>
                    {showDivider && (
                      <span aria-hidden="true" className="mx-0.5 mb-2.5 h-3.5 w-px shrink-0 bg-border/65" />
                    )}
                  </React.Fragment>
                );
              })}
            </div>

            {/* Windows Terminal–style [+ | ▾] split button blended into titlebar */}
            <div className="mb-[3px] ml-0.5 inline-flex h-7 shrink-0 items-center">
              <button
                type="button"
                onClick={onAddTab}
                aria-label={labels.newTab}
                title={labels.newTab}
                className="focus-ring text-muted-foreground hover:bg-background/70 hover:text-foreground grid h-7 w-7 place-items-center rounded-l-lg text-sm transition-colors"
              >
                +
              </button>
              <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-border/70" />
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={Boolean(routeMenu)}
                aria-label={labels.switchRoute}
                title={labels.switchRoute}
                onClick={(event) => {
                  const trigger = event.currentTarget;
                  setRouteMenu((prev) =>
                    prev
                      ? null
                      : {
                          rect: trigger.getBoundingClientRect(),
                          triggerEl: trigger,
                        }
                  );
                }}
                className={cn(
                  "focus-ring grid h-7 w-6 place-items-center rounded-r-lg transition-colors",
                  routeMenu
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:bg-background/70 hover:text-foreground"
                )}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className={cn("h-3.5 w-3.5 transition-transform duration-200", routeMenu && "rotate-180")}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
            </div>
          </div>

          {/* Center Draggable Titlebar Space (Windows Terminal style) */}
          <div aria-hidden="true" className="mb-[3px] hidden h-7 min-w-5 flex-1 items-center justify-center sm:flex">
            <span
              className={cn(
                "h-1 w-7 rounded-full opacity-0 transition-opacity duration-200 group-hover/titlebar:opacity-75",
                isFocused ? "bg-primary/60" : "bg-border"
              )}
            />
          </div>

          {/* Right Controls: [Detach] [Split] | [Minimize] [Maximize] [Close] */}
          <div
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            className="mb-[3px] flex shrink-0 cursor-default items-center gap-0.5"
          >
            <button
              type="button"
              disabled={!canDetachTab}
              onClick={() => onDetachTab(activeNavTab.id)}
              aria-label={labels.detachTabToWindow}
              title={labels.detachTabToWindow}
              className="focus-ring text-muted-foreground hover:bg-primary/12 hover:text-primary grid h-7 w-7 shrink-0 place-items-center rounded-lg transition-colors disabled:pointer-events-none disabled:opacity-35"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-3.5 w-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path d="M15 3h6v6" />
                <path d="M10 14 21 3" />
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
              </svg>
            </button>

            <button
              type="button"
              onClick={onToggleSplit}
              aria-pressed={isSplitMode}
              aria-label={isSplitMode ? labels.exitSplit : labels.splitSideBySide}
              title={isSplitMode ? labels.exitSplit : labels.splitSideBySide}
              className={cn(
                "focus-ring inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium transition-colors",
                isSplitMode
                  ? "bg-primary text-primary-foreground shadow-sm"
                  : "text-muted-foreground hover:bg-primary/12 hover:text-primary"
              )}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-3.5 w-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <rect width="18" height="16" x="3" y="4" rx="2" />
                <path d="M12 4v16" />
              </svg>
              <span className="hidden md:inline">
                {isSplitMode ? labels.exitSplit : labels.splitSideBySide}
              </span>
            </button>

            <span aria-hidden="true" className="ml-0.5 h-4 w-px shrink-0 bg-border/75" />

            <button
              type="button"
              onClick={onMinimize}
              aria-label={labels.minimizeWindow}
              title={labels.minimizeWindow}
              className="focus-ring text-muted-foreground hover:bg-background/80 hover:text-foreground grid h-7 w-7 place-items-center rounded-lg transition-colors"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-3.5 w-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
              >
                <path d="M6 12h12" />
              </svg>
            </button>

            <button
              type="button"
              onClick={onToggleMaximize}
              aria-label={win.maximized ? labels.unmaximizeWindow : labels.maximizeWindow}
              title={win.maximized ? labels.unmaximizeWindow : labels.maximizeWindow}
              className="focus-ring text-muted-foreground hover:bg-background/80 hover:text-foreground grid h-7 w-7 place-items-center rounded-lg transition-colors"
            >
              {win.maximized ? (
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className="h-3.5 w-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <rect width="11" height="11" x="5" y="8" rx="1.5" />
                  <path d="M9 8V5.5A1.5 1.5 0 0 1 10.5 4h7A1.5 1.5 0 0 1 19 5.5v7a1.5 1.5 0 0 1-1.5 1.5H16" />
                </svg>
              ) : (
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className="h-3.5 w-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <rect width="14" height="14" x="5" y="5" rx="2" />
                </svg>
              )}
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label={labels.closeWindow}
              title={labels.closeWindow}
              className="focus-ring text-muted-foreground hover:bg-destructive hover:text-destructive-foreground grid h-7 w-7 place-items-center rounded-lg transition-colors"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-3.5 w-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
              >
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
        </header>

        {routeMenu && (
          <TabRoutePopover
            anchorRect={routeMenu.rect}
            value={activeNavMatchedHref}
            ariaLabel={labels.switchRoute}
            options={routeOptions}
            triggerEl={routeMenu.triggerEl}
            onSelect={(next) => onSelectTabRoute(activeNavTab.id, next)}
            onClose={() => setRouteMenu(null)}
          />
        )}

        {/* Window Body: Single Pane OR Side-by-Side Resizable Split Panes */}
        <div
          ref={bodyRef}
          className={cn(
            "relative z-10 flex min-h-0 flex-1 overflow-hidden",
            win.maximized ? "rounded-b-xl" : "rounded-b-2xl"
          )}
        >
          <div
            style={
              isSplitMode
                ? { width: `calc(${(win.splitRatio * 100).toFixed(2)}% - 4px)`, flex: "0 0 auto" }
                : { width: "100%", flex: "1 1 0%" }
            }
            className="flex h-full min-h-0 min-w-0 flex-col"
          >
            <WindowSubPane
              tab={primaryTab}
              isSplitMode={isSplitMode}
              isSlotFocused={win.focusedSlot === "primary"}
              onFocusSlot={() =>
                onUpdateWindow((prev) =>
                  prev.focusedSlot === "primary" ? prev : { ...prev, focusedSlot: "primary" }
                )
              }
              onInternalHrefChange={(next) => onInternalTabHrefChange(primaryTab.id, next)}
              renderContent={renderContent}
            />
          </div>

          {isSplitMode && splitTab && (
            <>
              <div
                role="separator"
                tabIndex={0}
                aria-orientation="vertical"
                aria-label={labels.resizeSplit}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.stopPropagation();
                  splitResizeRef.current = { pointerId: event.pointerId };
                  setInteracting(true);
                  safeSetPointerCapture(event.currentTarget, event.pointerId);
                }}
                onPointerMove={(event) => {
                  if (
                    !splitResizeRef.current ||
                    splitResizeRef.current.pointerId !== event.pointerId ||
                    !bodyRef.current
                  ) {
                    return;
                  }
                  const rect = bodyRef.current.getBoundingClientRect();
                  if (!rect.width) return;
                  const nextRatio = clamp((event.clientX - rect.left) / rect.width, 0.25, 0.75);
                  onUpdateWindow((prev) => ({ ...prev, splitRatio: nextRatio }));
                }}
                onPointerUp={(event) => {
                  if (!splitResizeRef.current || splitResizeRef.current.pointerId !== event.pointerId) {
                    return;
                  }
                  splitResizeRef.current = null;
                  setInteracting(false);
                  safeReleasePointerCapture(event.currentTarget, event.pointerId);
                }}
                onPointerCancel={(event) => {
                  splitResizeRef.current = null;
                  setInteracting(false);
                  safeReleasePointerCapture(event.currentTarget, event.pointerId);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                  event.preventDefault();
                  const delta = event.key === "ArrowLeft" ? -0.05 : 0.05;
                  onUpdateWindow((prev) => ({
                    ...prev,
                    splitRatio: clamp(prev.splitRatio + delta, 0.25, 0.75),
                  }));
                }}
                className="nya-cursor-col-split border-border/65 bg-muted/40 hover:bg-primary/20 focus-ring flex w-2 shrink-0 select-none items-center justify-center border-x transition-colors"
              >
                <span className="bg-border group-hover:bg-primary h-8 w-0.5 rounded-full" />
              </div>

              <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
                <WindowSubPane
                  tab={splitTab}
                  isSplitMode
                  isSlotFocused={win.focusedSlot === "split"}
                  onFocusSlot={() =>
                    onUpdateWindow((prev) =>
                      prev.focusedSlot === "split" ? prev : { ...prev, focusedSlot: "split" }
                    )
                  }
                  onInternalHrefChange={(next) => onInternalTabHrefChange(splitTab.id, next)}
                  renderContent={renderContent}
                />
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

export const DeckWorkspace = React.forwardRef<DeckWorkspaceHandle, DeckWorkspaceProps>(function DeckWorkspace(
  {
    groups,
    pathname,
    storageKey = "nya.shell.deck",
    bottomInset = 12,
    enterFrom = "bottom",
    labels,
    renderPane,
    children,
  },
  ref
) {
  const flatItems = React.useMemo(() => groups.flatMap((group) => group.items), [groups]);

  const resolvedLabels: Required<DeckWorkspaceLabels> = {
    defaultSpaceName: labels?.defaultSpaceName ?? ((idx) => `Space ${idx}`),
    newSpace: labels?.newSpace ?? "New space tab",
    renameSpace: labels?.renameSpace ?? "Rename space",
    closeSpace: labels?.closeSpace ?? "Close space tab",
    windowManager: labels?.windowManager ?? "Windows",
    windowManagerEmpty: labels?.windowManagerEmpty ?? "No open windows in this space yet",
    tileWindows: labels?.tileWindows ?? "Tile windows",
    minimizeAll: labels?.minimizeAll ?? "Minimize all",
    closeAllWindows: labels?.closeAllWindows ?? "Clear space",
    newTab: labels?.newTab ?? "New tab in window",
    closeTab: labels?.closeTab ?? "Close tab",
    splitSideBySide: labels?.splitSideBySide ?? "Split",
    exitSplit: labels?.exitSplit ?? "Unsplit",
    detachTabToWindow: labels?.detachTabToWindow ?? "Detach tab to new window",
    closeSplitPane: labels?.closeSplitPane ?? "Close split view",
    resizeSplit: labels?.resizeSplit ?? "Resize split panes",
    resizeSnapGroup: labels?.resizeSnapGroup ?? "Resize snapped windows (double-click to reset 50/50)",
    moveToSpace: labels?.moveToSpace ?? "Move to space",
    focusWindow: labels?.focusWindow ?? "Focus",
    minimizeWindow: labels?.minimizeWindow ?? "Minimize",
    restoreWindow: labels?.restoreWindow ?? "Restore",
    maximizeWindow: labels?.maximizeWindow ?? "Maximize",
    unmaximizeWindow: labels?.unmaximizeWindow ?? "Restore size",
    closeWindow: labels?.closeWindow ?? "Close window",
    backHistory: labels?.backHistory ?? "Back",
    forwardHistory: labels?.forwardHistory ?? "Forward",
    switchRoute: labels?.switchRoute ?? "Switch page",
    openInNewWindow: labels?.openInNewWindow ?? "New window",
    openInWindowTab: labels?.openInWindowTab ?? "Add tab",
    blankCanvasHint:
      labels?.blankCanvasHint ??
      "Select any item from the navigation bar or press ⌘K to open a floating window.",
    fallbackPaneHint:
      labels?.fallbackPaneHint ?? "Supply renderPane on AppShell to mount independent routes inside windows.",
  };

  const [spaces, setSpaces] = React.useState<DeckSpaceState[]>(() => {
    const initialId = nextDeckId("space");
    return [{ id: initialId, name: resolvedLabels.defaultSpaceName(1), windows: [] }];
  });
  const [activeSpaceId, setActiveSpaceId] = React.useState<string>(() => spaces[0]?.id ?? "");
  const [hydrated, setHydrated] = React.useState(false);

  const [editingSpaceId, setEditingSpaceId] = React.useState<string | null>(null);
  const [editingSpaceDraft, setEditingSpaceDraft] = React.useState("");
  const [managerOpen, setManagerOpen] = React.useState(false);
  const [mobileRouteMenu, setMobileRouteMenu] = React.useState<{
    winId: string;
    rect: DOMRect;
    triggerEl: HTMLElement;
  } | null>(null);
  const [snapPreview, setSnapPreview] = React.useState<SnapPreviewMode>(null);
  const [snapGroupResizing, setSnapGroupResizing] = React.useState(false);
  const snapDividerDragRef = React.useRef<{ pointerId: number } | null>(null);
  const [attentionCounters, setAttentionCounters] = React.useState<Record<string, number>>({});

  const triggerWindowAttention = React.useCallback((winId: string) => {
    setAttentionCounters((prev) => ({
      ...prev,
      [winId]: (prev[winId] ?? 0) + 1,
    }));
  }, []);
  const [canvasSize, setCanvasSize] = React.useState<{ width: number; height: number }>({
    width: 1200,
    height: 760,
  });
  const [isMobile, setIsMobile] = React.useState(false);

  const canvasRef = React.useRef<HTMLDivElement>(null);
  const managerRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) {
        const parsed = sanitizePersistedV2(JSON.parse(raw));
        if (parsed) {
          setSpaces(parsed.spaces);
          setActiveSpaceId(parsed.activeSpaceId);
          setHydrated(true);
          return;
        }
      }
    } catch {
      /* ignore storage errors */
    }
    const firstId = nextDeckId("space");
    setSpaces([{ id: firstId, name: resolvedLabels.defaultSpaceName(1), windows: [] }]);
    setActiveSpaceId(firstId);
    setHydrated(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  React.useEffect(() => {
    if (!hydrated) return;
    try {
      const payload: PersistedDeckStateV2 = { version: 2, spaces, activeSpaceId };
      window.localStorage.setItem(storageKey, JSON.stringify(payload));
    } catch {
      /* ignore storage errors */
    }
  }, [activeSpaceId, hydrated, spaces, storageKey]);

  React.useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const mq = typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 767px)") : null;
    const updateMq = () => {
      if (mq) setIsMobile(mq.matches);
    };
    updateMq();
    mq?.addEventListener?.("change", updateMq);

    const el = canvasRef.current;
    let ro: ResizeObserver | null = null;
    const measure = () => {
      if (!canvasRef.current) return;
      const rect = canvasRef.current.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setCanvasSize({ width: Math.round(rect.width), height: Math.round(rect.height) });
      }
    };
    measure();
    if (el && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(measure);
      ro.observe(el);
    }
    window.addEventListener("resize", measure);
    return () => {
      mq?.removeEventListener?.("change", updateMq);
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const closeManager = React.useCallback(() => setManagerOpen(false), []);

  const bounds = React.useMemo(
    () => computeCanvasBounds(canvasSize.width, canvasSize.height, bottomInset),
    [bottomInset, canvasSize.height, canvasSize.width]
  );

  const maxBounds = React.useMemo<DeckWindowRect>(
    () => bounds,
    [bounds]
  );

  const routeOptions = React.useMemo<SelectMenuOption<string>[]>(
    () =>
      flatItems.map((item) => ({
        value: item.href,
        label: item.label,
        description: item.description,
        icon: item.icon,
      })),
    [flatItems]
  );

  const resolveMatchedItem = React.useCallback(
    (href: string): AppShellNavItem | undefined =>
      flatItems.find((item) => isRouteMatch(href, item.href)) ?? flatItems[0],
    [flatItems]
  );

  const findUnusedHref = React.useCallback(
    (windows: ReadonlyArray<DeckWindowState>): string | null => {
      const usedHrefs = windows.flatMap((w) => w.tabs.map((t) => t.history[t.historyIndex] ?? "/"));
      const unused = flatItems.find((item) => !usedHrefs.some((used) => isSamePageRoute(used, item.href)));
      return unused ? normalizeHref(unused.href) : null;
    },
    [flatItems]
  );

  const activeSpace = React.useMemo(
    () => spaces.find((s) => s.id === activeSpaceId) ?? spaces[0]!,
    [activeSpaceId, spaces]
  );

  const updateActiveSpaceWindows = React.useCallback(
    (updater: (prev: DeckWindowState[]) => DeckWindowState[]) => {
      setSpaces((prev) =>
        prev.map((space) =>
          space.id === activeSpace.id ? { ...space, windows: updater(space.windows) } : space
        )
      );
    },
    [activeSpace.id]
  );

  const spawnWindow = React.useCallback(
    (targetHref?: string) => {
      const href = normalizeHref(targetHref ?? pathname ?? flatItems[0]?.href ?? "/");
      const existing = findOpenTabInWindows(activeSpace.windows, href);
      if (existing) {
        updateActiveSpaceWindows((prev) => promoteAndActivateTab(prev, existing.winId, existing.tabId, href));
        triggerWindowAttention(existing.winId);
        return;
      }

      const tabId = nextDeckId("tab");
      const winId = nextDeckId("win");
      updateActiveSpaceWindows((prev) => {
        const hit = findOpenTabInWindows(prev, href);
        if (hit) {
          return promoteAndActivateTab(prev, hit.winId, hit.tabId, href);
        }
        const rect = createCascadedRect(prev.length, bounds);
        return [
          ...prev,
          {
            id: winId,
            tabs: [{ id: tabId, history: [href], historyIndex: 0 }],
            activeTabId: tabId,
            splitTabId: null,
            splitRatio: 0.5,
            focusedSlot: "primary",
            ...rect,
            minimized: false,
            maximized: false,
            snapped: null,
          },
        ];
      });
    },
    [activeSpace.windows, bounds, flatItems, pathname, triggerWindowAttention, updateActiveSpaceWindows]
  );

  const openTabInFocusedWindow = React.useCallback(
    (targetHref: string) => {
      const href = normalizeHref(targetHref);
      const existing = findOpenTabInWindows(activeSpace.windows, href);
      if (existing) {
        updateActiveSpaceWindows((prev) => promoteAndActivateTab(prev, existing.winId, existing.tabId, href));
        triggerWindowAttention(existing.winId);
        return;
      }

      const topVisible = [...activeSpace.windows].reverse().find((w) => !w.minimized);
      if (!topVisible) {
        spawnWindow(href);
        return;
      }
      const tabId = nextDeckId("tab");
      updateActiveSpaceWindows((prev) =>
        prev.map((win) => {
          if (win.id !== topVisible.id) return win;
          const nextTabs = [...win.tabs, { id: tabId, history: [href], historyIndex: 0 }];
          if (win.splitTabId && win.focusedSlot === "split") {
            return { ...win, tabs: nextTabs, splitTabId: tabId };
          }
          return { ...win, tabs: nextTabs, activeTabId: tabId };
        })
      );
    },
    [activeSpace.windows, spawnWindow, triggerWindowAttention, updateActiveSpaceWindows]
  );

  const createSpace = React.useCallback(
    (customName?: string) => {
      const id = nextDeckId("space");
      setSpaces((prev) => [
        ...prev,
        {
          id,
          name: customName?.trim() || resolvedLabels.defaultSpaceName(prev.length + 1),
          windows: [],
        },
      ]);
      setActiveSpaceId(id);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [resolvedLabels.defaultSpaceName]
  );

  React.useImperativeHandle(
    ref,
    () => ({
      spawnWindow,
      openTabInFocusedWindow,
      createSpace,
    }),
    [createSpace, openTabInFocusedWindow, spawnWindow]
  );

  const renameSpace = (spaceId: string, nextName: string) => {
    const trimmed = nextName.trim();
    if (!trimmed) return;
    setSpaces((prev) => prev.map((space) => (space.id === spaceId ? { ...space, name: trimmed } : space)));
  };

  const closeSpace = (spaceId: string) => {
    setSpaces((prev) => {
      if (prev.length <= 1) return prev;
      const idx = prev.findIndex((s) => s.id === spaceId);
      const next = prev.filter((s) => s.id !== spaceId);
      if (activeSpaceId === spaceId) {
        const fallback = next[Math.max(0, idx - 1)] ?? next[0];
        if (fallback) setActiveSpaceId(fallback.id);
      }
      return next;
    });
  };

  const focusWindow = (winId: string) => {
    updateActiveSpaceWindows((prev) => {
      const idx = prev.findIndex((w) => w.id === winId);
      if (idx === -1) return prev;
      const target = prev[idx]!;
      if (idx === prev.length - 1 && !target.minimized) return prev;
      return [...prev.filter((w) => w.id !== winId), { ...target, minimized: false }];
    });
  };

  const minimizeWindow = (winId: string) => {
    updateActiveSpaceWindows((prev) => prev.map((w) => (w.id === winId ? { ...w, minimized: true } : w)));
  };

  const closeWindow = (winId: string) => {
    updateActiveSpaceWindows((prev) => prev.filter((w) => w.id !== winId));
  };

  const toggleMaximizeWindow = (winId: string) => {
    focusWindow(winId);
    updateActiveSpaceWindows((prev) =>
      prev.map((w) => {
        if (w.id !== winId) return w;
        if (w.maximized) {
          const restored = w.restoreRect ?? createCascadedRect(0, bounds);
          return {
            ...w,
            ...clampRectToCanvas(restored, bounds),
            maximized: false,
            snapped: null,
          };
        }
        return {
          ...w,
          restoreRect: { x: w.x, y: w.y, width: w.width, height: w.height },
          maximized: true,
          snapped: null,
          minimized: false,
        };
      })
    );
  };

  const addTabToWindow = (winId: string) => {
    const unusedHref = findUnusedHref(activeSpace.windows);
    if (!unusedHref) {
      focusWindow(winId);
      triggerWindowAttention(winId);
      return;
    }
    focusWindow(winId);
    updateActiveSpaceWindows((prev) =>
      prev.map((win) => {
        if (win.id !== winId) return win;
        const tabId = nextDeckId("tab");
        return {
          ...win,
          tabs: [...win.tabs, { id: tabId, history: [unusedHref], historyIndex: 0 }],
          activeTabId: win.focusedSlot === "split" && win.splitTabId ? win.activeTabId : tabId,
          splitTabId: win.focusedSlot === "split" && win.splitTabId ? tabId : win.splitTabId,
        };
      })
    );
  };

  const selectTabInWindow = (winId: string, tabId: string) => {
    focusWindow(winId);
    updateActiveSpaceWindows((prev) =>
      prev.map((win) => {
        if (win.id !== winId) return win;
        if (!win.splitTabId) {
          return { ...win, activeTabId: tabId, focusedSlot: "primary" };
        }
        if (tabId === win.activeTabId) {
          return { ...win, focusedSlot: "primary" };
        }
        if (tabId === win.splitTabId) {
          return { ...win, focusedSlot: "split" };
        }
        if (win.focusedSlot === "split") {
          return { ...win, splitTabId: tabId };
        }
        return { ...win, activeTabId: tabId };
      })
    );
  };

  const closeTabInWindow = (winId: string, tabId: string) => {
    updateActiveSpaceWindows((prev) => {
      const result: DeckWindowState[] = [];
      for (const win of prev) {
        if (win.id !== winId) {
          result.push(win);
          continue;
        }
        const remaining = win.tabs.filter((t) => t.id !== tabId);
        if (remaining.length === 0) {
          continue;
        }
        let nextActive = win.activeTabId;
        let nextSplit = win.splitTabId;
        if (tabId === win.activeTabId) {
          nextActive =
            nextSplit && remaining.some((t) => t.id === nextSplit)
              ? nextSplit
              : remaining[remaining.length - 1]!.id;
          if (nextSplit === nextActive) nextSplit = null;
        } else if (tabId === win.splitTabId) {
          nextSplit = null;
        }
        result.push({
          ...win,
          tabs: remaining,
          activeTabId: nextActive,
          splitTabId: nextSplit,
          focusedSlot: nextSplit ? win.focusedSlot : "primary",
        });
      }
      return result;
    });
  };

  const detachTabToNewWindow = (winId: string, tabId: string) => {
    updateActiveSpaceWindows((prev) => {
      const sourceWin = prev.find((w) => w.id === winId);
      const targetTab = sourceWin?.tabs.find((t) => t.id === tabId);
      if (!sourceWin || !targetTab || sourceWin.tabs.length <= 1) return prev;

      const remaining = sourceWin.tabs.filter((t) => t.id !== tabId);
      let nextActive = sourceWin.activeTabId;
      let nextSplit = sourceWin.splitTabId;
      if (tabId === sourceWin.activeTabId) {
        nextActive = nextSplit && remaining.some((t) => t.id === nextSplit) ? nextSplit : remaining[0]!.id;
        if (nextSplit === nextActive) nextSplit = null;
      } else if (tabId === sourceWin.splitTabId) {
        nextSplit = null;
      }

      const newWinId = nextDeckId("win");
      const rect = createCascadedRect(prev.length, bounds);
      return [
        ...prev.map((w) =>
          w.id === winId
            ? {
                ...w,
                tabs: remaining,
                activeTabId: nextActive,
                splitTabId: nextSplit,
                focusedSlot: nextSplit ? w.focusedSlot : "primary",
              }
            : w
        ),
        {
          id: newWinId,
          tabs: [targetTab],
          activeTabId: targetTab.id,
          splitTabId: null,
          splitRatio: 0.5,
          focusedSlot: "primary",
          ...rect,
          minimized: false,
          maximized: false,
          snapped: null,
        },
      ];
    });
  };

  const toggleSplitInWindow = (winId: string) => {
    const targetWin = activeSpace.windows.find((w) => w.id === winId);
    if (!targetWin) return;

    if (!targetWin.splitTabId && targetWin.tabs.length <= 1) {
      const unusedHref = findUnusedHref(activeSpace.windows);
      if (!unusedHref) {
        focusWindow(winId);
        triggerWindowAttention(winId);
        return;
      }
      focusWindow(winId);
      const createdId = nextDeckId("tab");
      updateActiveSpaceWindows((prev) =>
        prev.map((win) => {
          if (win.id !== winId) return win;
          const minSplitWidth = Math.min(bounds.width, Math.max(win.width, 820));
          const clamped = clampRectToCanvas({ ...win, width: minSplitWidth }, bounds);
          return {
            ...win,
            ...clamped,
            tabs: [...win.tabs, { id: createdId, history: [unusedHref], historyIndex: 0 }],
            splitTabId: createdId,
            focusedSlot: "split",
          };
        })
      );
      return;
    }

    focusWindow(winId);
    updateActiveSpaceWindows((prev) =>
      prev.map((win) => {
        if (win.id !== winId) return win;
        if (win.splitTabId) {
          return { ...win, splitTabId: null, focusedSlot: "primary" };
        }
        const existingOther = win.tabs.find((t) => t.id !== win.activeTabId);
        if (!existingOther) return win;
        const minSplitWidth = Math.min(bounds.width, Math.max(win.width, 820));
        const clamped = clampRectToCanvas({ ...win, width: minSplitWidth }, bounds);
        return {
          ...win,
          ...clamped,
          splitTabId: existingOther.id,
          focusedSlot: "split",
        };
      })
    );
  };

  const selectTabRoute = (winId: string, tabId: string, nextHref: string) => {
    const normalized = normalizeHref(nextHref);
    const existing = findOpenTabInWindows(activeSpace.windows, normalized);
    if (existing && !(existing.winId === winId && existing.tabId === tabId)) {
      updateActiveSpaceWindows((prev) =>
        promoteAndActivateTab(prev, existing.winId, existing.tabId, normalized)
      );
      triggerWindowAttention(existing.winId);
      return;
    }

    updateActiveSpaceWindows((prev) => {
      let changed = false;
      const next = prev.map((win) => {
        if (win.id !== winId) return win;
        let winChanged = false;
        const tabs = win.tabs.map((tab) => {
          if (tab.id !== tabId) return tab;
          const updated = appendHistoryEntry(tab, normalized);
          if (updated !== tab) winChanged = true;
          return updated;
        });
        if (!winChanged) return win;
        changed = true;
        return { ...win, tabs };
      });
      return changed ? next : prev;
    });
  };

  const handleInternalTabHrefChange = (winId: string, tabId: string, nextHref: string) => {
    const normalized = normalizeHref(nextHref);
    updateActiveSpaceWindows((prev) => {
      let changed = false;
      const next = prev.map((win) => {
        if (win.id !== winId) return win;
        let winChanged = false;
        const tabs = win.tabs.map((tab) => {
          if (tab.id !== tabId) return tab;
          const current = normalizeHref(tab.history[tab.historyIndex] ?? "/");
          if (current === normalized) return tab;
          if (tab.historyIndex > 0 && normalizeHref(tab.history[tab.historyIndex - 1] ?? "") === normalized) {
            winChanged = true;
            return { ...tab, historyIndex: tab.historyIndex - 1 };
          }
          if (
            tab.historyIndex < tab.history.length - 1 &&
            normalizeHref(tab.history[tab.historyIndex + 1] ?? "") === normalized
          ) {
            winChanged = true;
            return { ...tab, historyIndex: tab.historyIndex + 1 };
          }
          const updated = appendHistoryEntry(tab, normalized);
          if (updated !== tab) winChanged = true;
          return updated;
        });
        if (!winChanged) return win;
        changed = true;
        return { ...win, tabs };
      });
      return changed ? next : prev;
    });
  };

  const stepTabHistory = (winId: string, tabId: string, delta: -1 | 1) => {
    updateActiveSpaceWindows((prev) =>
      prev.map((win) => {
        if (win.id !== winId) return win;
        return {
          ...win,
          tabs: win.tabs.map((tab) => {
            if (tab.id !== tabId) return tab;
            const nextIdx = clamp(tab.historyIndex + delta, 0, tab.history.length - 1);
            return nextIdx === tab.historyIndex ? tab : { ...tab, historyIndex: nextIdx };
          }),
        };
      })
    );
  };

  const moveWindowToSpace = (winId: string, targetSpaceId: string) => {
    if (targetSpaceId === activeSpace.id) return;
    const source = spaces.find((s) => s.id === activeSpace.id);
    const target = spaces.find((s) => s.id === targetSpaceId);
    const moving = source?.windows.find((w) => w.id === winId);
    if (!moving || !target) return;

    const uniqueTabs = moving.tabs.filter(
      (tab) => !findOpenTabInWindows(target.windows, tab.history[tab.historyIndex] ?? "/")
    );

    if (uniqueTabs.length === 0) {
      const firstHref = moving.tabs[0]?.history[moving.tabs[0].historyIndex] ?? "/";
      const hitInTarget = findOpenTabInWindows(target.windows, firstHref);
      setSpaces((prev) =>
        prev.map((space) => {
          if (space.id === activeSpace.id) {
            return { ...space, windows: space.windows.filter((w) => w.id !== winId) };
          }
          if (space.id === targetSpaceId && hitInTarget) {
            return {
              ...space,
              windows: promoteAndActivateTab(space.windows, hitInTarget.winId, hitInTarget.tabId, firstHref),
            };
          }
          return space;
        })
      );
      setActiveSpaceId(targetSpaceId);
      if (hitInTarget) triggerWindowAttention(hitInTarget.winId);
      return;
    }

    const nextActiveId = uniqueTabs.some((t) => t.id === moving.activeTabId)
      ? moving.activeTabId
      : uniqueTabs[0]!.id;
    const nextSplitId =
      moving.splitTabId &&
      moving.splitTabId !== nextActiveId &&
      uniqueTabs.some((t) => t.id === moving.splitTabId)
        ? moving.splitTabId
        : null;

    setSpaces((prev) =>
      prev.map((space) => {
        if (space.id === activeSpace.id) {
          return { ...space, windows: space.windows.filter((w) => w.id !== winId) };
        }
        if (space.id === targetSpaceId) {
          return {
            ...space,
            windows: [
              ...space.windows,
              {
                ...moving,
                tabs: uniqueTabs,
                activeTabId: nextActiveId,
                splitTabId: nextSplitId,
                focusedSlot: nextSplitId ? moving.focusedSlot : "primary",
                minimized: false,
              },
            ],
          };
        }
        return space;
      })
    );
  };

  const setActiveSpaceSnapRatio = React.useCallback(
    (nextRatio: number) => {
      const usable = Math.max(MIN_WIN_WIDTH * 2, bounds.width - SNAP_PAIR_GAP);
      const minRatio = clamp(MIN_WIN_WIDTH / Math.max(1, usable), 0.2, 0.5);
      const maxRatio = clamp(1 - MIN_WIN_WIDTH / Math.max(1, usable), 0.5, 0.8);
      const clampedRatio = clamp(nextRatio, minRatio, maxRatio);
      setSpaces((prev) =>
        prev.map((space) =>
          space.id === activeSpace.id ? { ...space, snapSplitRatio: clampedRatio } : space
        )
      );
    },
    [activeSpace.id, bounds.width]
  );

  const tileWindowsInActiveSpace = () => {
    if (activeSpace.windows.length === 2) {
      setSpaces((prev) =>
        prev.map((space) => {
          if (space.id !== activeSpace.id) return space;
          return {
            ...space,
            snapSplitRatio: 0.5,
            windows: space.windows.map((win, idx) => ({
              ...win,
              restoreRect: win.restoreRect ?? {
                x: win.x,
                y: win.y,
                width: win.width,
                height: win.height,
              },
              minimized: false,
              maximized: false,
              snapped: idx === 0 ? "left" : "right",
            })),
          };
        })
      );
      return;
    }

    updateActiveSpaceWindows((prev) => {
      if (prev.length === 0) return prev;
      const gap = 6;
      const colsCount = Math.ceil(Math.sqrt(prev.length));
      const rowsCount = Math.ceil(prev.length / colsCount);
      const cellW = Math.max(MIN_WIN_WIDTH, Math.floor((bounds.width - gap * (colsCount - 1)) / colsCount));
      const cellH = Math.max(MIN_WIN_HEIGHT, Math.floor((bounds.height - gap * (rowsCount - 1)) / rowsCount));
      return prev.map((win, idx) => {
        const c = idx % colsCount;
        const r = Math.floor(idx / colsCount);
        return {
          ...win,
          x: clamp(bounds.x + c * (cellW + gap), bounds.x, bounds.x + bounds.width - cellW),
          y: clamp(bounds.y + r * (cellH + gap), bounds.y, bounds.y + bounds.height - cellH),
          width: cellW,
          height: cellH,
          minimized: false,
          maximized: false,
          snapped: null,
        };
      });
    });
  };

  const minimizeAllInActiveSpace = () => {
    updateActiveSpaceWindows((prev) => prev.map((w) => ({ ...w, minimized: true })));
  };

  const clearActiveSpace = () => {
    updateActiveSpaceWindows(() => []);
  };

  const primaryTabIdGlobal = activeSpace.windows[0]?.tabs[0]?.id ?? null;

  const renderPaneContent = (paneId: string, href: string, onHrefChange: (nextHref: string) => void) => {
    if (renderPane) {
      return renderPane({ paneId, href, mode: "window", onHrefChange });
    }
    if (children && paneId === primaryTabIdGlobal) {
      return children;
    }
    return (
      <div className="text-muted-foreground flex min-h-[14rem] flex-col items-center justify-center gap-2 p-6 text-center text-xs">
        <span className="text-foreground font-medium">{href}</span>
        <span>{resolvedLabels.fallbackPaneHint}</span>
      </div>
    );
  };

  const visibleWindows = activeSpace.windows.filter((w) => !w.minimized);
  const topFocusedWindowId = visibleWindows[visibleWindows.length - 1]?.id ?? null;
  const activeSnapRatio = activeSpace.snapSplitRatio ?? 0.5;

  // Locate topmost visible left & right snapped windows with their actual z-indices
  let leftSnapEntry: { win: DeckWindowState; zIndex: number } | null = null;
  let rightSnapEntry: { win: DeckWindowState; zIndex: number } | null = null;
  activeSpace.windows.forEach((win, idx) => {
    if (win.minimized) return;
    const rankZ = Math.min(28, 10 + idx);
    if (win.snapped === "left") leftSnapEntry = { win, zIndex: rankZ };
    else if (win.snapped === "right") rightSnapEntry = { win, zIndex: rankZ };
  });

  const hasSnapPair =
    !visibleWindows.some((w) => w.maximized) && leftSnapEntry !== null && rightSnapEntry !== null;
  const snapDividerZ =
    leftSnapEntry && rightSnapEntry
      ? Math.min((leftSnapEntry as { zIndex: number }).zIndex, (rightSnapEntry as { zIndex: number }).zIndex)
      : 10;
  const isSnapPairUnoccluded =
    hasSnapPair &&
    !activeSpace.windows.some((w, idx) => {
      if (w.minimized) return false;
      if (
        w.id === (leftSnapEntry as { win: DeckWindowState }).win.id ||
        w.id === (rightSnapEntry as { win: DeckWindowState }).win.id
      ) {
        return false;
      }
      return Math.min(28, 10 + idx) > snapDividerZ;
    });

  const promoteSnapPair = () => {
    if (!leftSnapEntry || !rightSnapEntry) return;
    const leftId = (leftSnapEntry as { win: DeckWindowState }).win.id;
    const rightId = (rightSnapEntry as { win: DeckWindowState }).win.id;
    updateActiveSpaceWindows((prev) => {
      const pair = prev.filter((w) => w.id === leftId || w.id === rightId);
      if (pair.length < 2) return prev;
      const others = prev.filter((w) => w.id !== leftId && w.id !== rightId);
      return [...others, ...pair];
    });
  };

  const snapLeftRect = computeSnapSideRect("left", bounds, activeSnapRatio);
  const snapRightRect = computeSnapSideRect("right", bounds, activeSnapRatio);
  const totalWindowsAcrossSpaces = spaces.reduce((acc, s) => acc + s.windows.length, 0);

  const summarizeWindow = (win: DeckWindowState): string => {
    const pTab = win.tabs.find((t) => t.id === win.activeTabId) ?? win.tabs[0];
    const pHref = pTab?.history[pTab.historyIndex] ?? "/";
    const pLabel = resolveMatchedItem(pHref)?.label ?? pHref;
    if (win.splitTabId) {
      const sTab = win.tabs.find((t) => t.id === win.splitTabId);
      const sHref = sTab?.history[sTab.historyIndex] ?? "/";
      const sLabel = resolveMatchedItem(sHref)?.label ?? sHref;
      return `${pLabel} ◫ ${sLabel}`;
    }
    return win.tabs.length > 1 ? `${pLabel} (+${win.tabs.length - 1})` : pLabel;
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      {/* Workspace Space Tabs + Window Manager Top Strip */}
      <div className="border-border/70 bg-background/65 relative z-30 flex h-10 shrink-0 items-center justify-between gap-2 border-b px-3 backdrop-blur-md">
        {/* Left: Workspace Space Tabs (e.g. Posts / 储存库) */}
        <div className="nya-deck-scroll flex min-w-0 items-center gap-1.5 overflow-x-auto py-1">
          {spaces.map((space) => {
            const isCurrent = space.id === activeSpace.id;
            const isEditing = editingSpaceId === space.id;
            return (
              <div
                key={space.id}
                className={cn(
                  "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-all",
                  isCurrent
                    ? "border-primary/45 bg-primary/12 text-primary shadow-sm"
                    : "border-border/80 bg-card/75 text-muted-foreground hover:text-foreground"
                )}
              >
                {isEditing ? (
                  <input
                    type="text"
                    autoFocus
                    value={editingSpaceDraft}
                    aria-label={resolvedLabels.renameSpace}
                    onChange={(event) => setEditingSpaceDraft(event.target.value)}
                    onBlur={() => {
                      renameSpace(space.id, editingSpaceDraft);
                      setEditingSpaceId(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        renameSpace(space.id, editingSpaceDraft);
                        setEditingSpaceId(null);
                      } else if (event.key === "Escape") {
                        setEditingSpaceId(null);
                      }
                    }}
                    className="nya-raw-input text-foreground w-24 bg-transparent text-xs outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveSpaceId(space.id)}
                    onDoubleClick={() => {
                      setEditingSpaceId(space.id);
                      setEditingSpaceDraft(space.name);
                    }}
                    title={`${space.name} (${resolvedLabels.renameSpace})`}
                    className="focus-ring inline-flex items-center gap-1.5 rounded"
                  >
                    <span className="max-w-28 truncate">{space.name}</span>
                    {space.windows.length > 0 && (
                      <span
                        className={cn(
                          "rounded-full px-1.5 font-mono text-[10px]",
                          isCurrent ? "bg-primary/20 text-primary" : "bg-muted text-muted-foreground"
                        )}
                      >
                        {space.windows.length}
                      </span>
                    )}
                  </button>
                )}

                {spaces.length > 1 && !isEditing && (
                  <button
                    type="button"
                    aria-label={`${resolvedLabels.closeSpace}: ${space.name}`}
                    onClick={() => closeSpace(space.id)}
                    className="hover:bg-muted/80 -mr-1 grid h-4 w-4 place-items-center rounded-full text-[11px]"
                  >
                    ×
                  </button>
                )}
              </div>
            );
          })}

          <button
            type="button"
            onClick={() => createSpace()}
            aria-label={resolvedLabels.newSpace}
            title={resolvedLabels.newSpace}
            className="focus-ring border-border/80 bg-card/75 text-muted-foreground hover:border-primary/40 hover:text-primary grid h-7 w-7 shrink-0 place-items-center rounded-full border text-sm transition-colors"
          >
            +
          </button>
        </div>

        {/* Right: Active Space Window Pills + Global Window Manager Popover */}
        <div className="flex shrink-0 items-center gap-1.5">
          {activeSpace.windows.length > 0 && (
            <div className="nya-deck-scroll hidden max-w-[28rem] items-center gap-1 overflow-x-auto xl:flex">
              {activeSpace.windows.map((win) => {
                const isTop = !win.minimized && win.id === topFocusedWindowId;
                const summary = summarizeWindow(win);
                return (
                  <button
                    key={win.id}
                    type="button"
                    onClick={() => {
                      if (win.minimized) focusWindow(win.id);
                      else if (isTop) minimizeWindow(win.id);
                      else focusWindow(win.id);
                    }}
                    className={cn(
                      "focus-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium transition-all",
                      win.minimized
                        ? "border-border/80 bg-muted/40 text-muted-foreground border-dashed opacity-75 hover:opacity-100"
                        : isTop
                          ? "border-primary/45 bg-primary text-primary-foreground shadow-sm"
                          : "border-border/80 bg-card/85 text-foreground hover:border-primary/35"
                    )}
                  >
                    <span className="max-w-32 truncate">{summary}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div ref={managerRef} className="relative">
            <button
              type="button"
              aria-expanded={managerOpen}
              onClick={() => setManagerOpen((prev) => !prev)}
              className={cn(
                "focus-ring inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors",
                managerOpen
                  ? "border-primary/50 bg-primary/15 text-primary"
                  : "border-border/80 bg-card/85 text-foreground hover:border-primary/40 hover:text-primary"
              )}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-3.5 w-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <rect width="14" height="12" x="3" y="4" rx="2" />
                <path d="M11 10h8a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2Z" />
              </svg>
              <span>{resolvedLabels.windowManager}</span>
              <span className="bg-primary/15 text-primary rounded-full px-1.5 font-mono text-[10px]">
                {totalWindowsAcrossSpaces}
              </span>
            </button>

            <FloatingPanel
              open={managerOpen}
              anchorRef={managerRef}
              onClose={closeManager}
              align="end"
              sideOffset={7}
              minWidth={320}
              maxWidth={392}
              role="dialog"
              ariaLabel={resolvedLabels.windowManager}
              className="nya-glass-float animate-nya-pop-in text-popover-foreground w-80 overflow-y-auto rounded-2xl p-3 shadow-xl sm:w-96"
            >
                {/* Active Space Rename + Quick Actions */}
                <div className="border-border/75 flex items-center justify-between gap-2 border-b pb-2.5">
                  <input
                    type="text"
                    value={activeSpace.name}
                    aria-label={resolvedLabels.renameSpace}
                    onChange={(event) => renameSpace(activeSpace.id, event.target.value)}
                    className="nya-input-alive text-foreground h-7 min-w-0 flex-1 rounded-lg px-2.5 text-xs font-medium"
                  />
                  <button
                    type="button"
                    onClick={() => createSpace()}
                    className="focus-ring border-border/80 bg-card text-foreground hover:border-primary/45 hover:text-primary h-7 shrink-0 rounded-lg border px-2.5 text-xs font-medium transition-colors"
                  >
                    + {resolvedLabels.newSpace}
                  </button>
                </div>

                {activeSpace.windows.length > 0 && (
                  <div className="border-border/75 flex flex-wrap items-center gap-1.5 border-b py-2">
                    <button
                      type="button"
                      onClick={() => {
                        tileWindowsInActiveSpace();
                        setManagerOpen(false);
                      }}
                      className="focus-ring border-border/80 bg-muted/45 text-foreground hover:border-primary/40 hover:text-primary rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors"
                    >
                      {resolvedLabels.tileWindows}
                    </button>
                    <button
                      type="button"
                      onClick={minimizeAllInActiveSpace}
                      className="focus-ring border-border/80 bg-muted/45 text-foreground hover:border-primary/40 hover:text-primary rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors"
                    >
                      {resolvedLabels.minimizeAll}
                    </button>
                    <button
                      type="button"
                      onClick={clearActiveSpace}
                      className="focus-ring border-border/80 bg-muted/45 text-muted-foreground hover:border-destructive/40 hover:text-destructive ml-auto rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors"
                    >
                      {resolvedLabels.closeAllWindows}
                    </button>
                  </div>
                )}

                {/* Open Windows List in Active Space */}
                <div className="nya-deck-scroll mt-2 max-h-72 space-y-1.5 overflow-y-auto">
                  {activeSpace.windows.length === 0 ? (
                    <div className="text-muted-foreground py-6 text-center text-xs">
                      {resolvedLabels.windowManagerEmpty}
                    </div>
                  ) : (
                    activeSpace.windows.map((win) => {
                      const summary = summarizeWindow(win);
                      const otherSpaces = spaces.filter((s) => s.id !== activeSpace.id);
                      return (
                        <div
                          key={win.id}
                          className="border-border/75 bg-card/75 flex flex-col gap-1.5 rounded-xl border p-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                focusWindow(win.id);
                                setManagerOpen(false);
                              }}
                              className="focus-ring text-foreground hover:text-primary min-w-0 flex-1 truncate text-left text-xs font-medium"
                            >
                              {summary}
                            </button>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() => toggleSplitInWindow(win.id)}
                                className={cn(
                                  "focus-ring rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors",
                                  win.splitTabId
                                    ? "bg-primary/15 text-primary"
                                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                                )}
                              >
                                {win.splitTabId ? resolvedLabels.exitSplit : resolvedLabels.splitSideBySide}
                              </button>
                              <button
                                type="button"
                                onClick={() => (win.minimized ? focusWindow(win.id) : minimizeWindow(win.id))}
                                className="focus-ring text-muted-foreground hover:bg-muted hover:text-foreground rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors"
                              >
                                {win.minimized ? resolvedLabels.restoreWindow : resolvedLabels.minimizeWindow}
                              </button>
                              <button
                                type="button"
                                aria-label={`${resolvedLabels.closeWindow}: ${summary}`}
                                onClick={() => closeWindow(win.id)}
                                className="focus-ring text-muted-foreground hover:bg-destructive/15 hover:text-destructive rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors"
                              >
                                ×
                              </button>
                            </div>
                          </div>

                          {otherSpaces.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1 pt-0.5">
                              <span className="text-muted-foreground text-[10px]">
                                {resolvedLabels.moveToSpace}:
                              </span>
                              {otherSpaces.map((targetSpace) => (
                                <button
                                  key={targetSpace.id}
                                  type="button"
                                  onClick={() => moveWindowToSpace(win.id, targetSpace.id)}
                                  className="focus-ring border-border/80 bg-background/80 text-muted-foreground hover:border-primary/40 hover:text-primary rounded-full border px-2 py-0.5 text-[10px] font-medium"
                                >
                                  → {targetSpace.name}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
            </FloatingPanel>
          </div>
        </div>
      </div>

      {/* Main Blank / Floating Window Desktop Canvas */}
      <div ref={canvasRef} className="relative z-10 min-h-0 flex-1 overflow-hidden">
        {/* Blank Canvas Subtle Hint when 0 visible windows */}
        {visibleWindows.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
            <p className="text-muted-foreground/65 max-w-sm select-none text-center text-xs">
              {resolvedLabels.blankCanvasHint}
            </p>
          </div>
        )}

        {/* Edge-Snap Split Preview Overlay */}
        {snapPreview && !isMobile && (
          <div
            aria-hidden="true"
            style={
              snapPreview === "maximize"
                ? {
                    left: `${maxBounds.x}px`,
                    top: `${maxBounds.y}px`,
                    width: `${maxBounds.width}px`,
                    height: `${maxBounds.height}px`,
                  }
                : snapPreview === "left"
                  ? {
                      left: `${snapLeftRect.x}px`,
                      top: `${snapLeftRect.y}px`,
                      width: `${snapLeftRect.width}px`,
                      height: `${snapLeftRect.height}px`,
                    }
                  : {
                      left: `${snapRightRect.x}px`,
                      top: `${snapRightRect.y}px`,
                      width: `${snapRightRect.width}px`,
                      height: `${snapRightRect.height}px`,
                    }
            }
            className={cn(
              "border-primary/55 bg-primary/12 pointer-events-none absolute z-[9] border-2 border-dashed backdrop-blur-[2px] transition-all duration-150",
              snapPreview === "maximize" ? "rounded-xl" : "rounded-2xl"
            )}
          />
        )}

        {/* Mobile (< 768px): Render focused window full-canvas */}
        {isMobile ? (
          visibleWindows.length > 0 ? (
            <div className="flex h-full flex-col p-2 pb-20">
              {(() => {
                const topWin = visibleWindows[visibleWindows.length - 1]!;
                const activeTab = topWin.tabs.find((t) => t.id === topWin.activeTabId) ?? topWin.tabs[0]!;
                const canGoBack = activeTab.historyIndex > 0;
                const canGoForward = activeTab.historyIndex < activeTab.history.length - 1;
                const activeHref = activeTab.history[activeTab.historyIndex] ?? "/";
                const activeMatchedHref = resolveMatchedItem(activeHref)?.href ?? cleanPath(activeHref);
                return (
                  <div className="border-border/80 bg-card/95 flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border shadow-md">
                    <div className="nya-wt-titlebar border-border/75 from-primary/[0.09] via-muted/85 to-muted/75 dark:from-primary/[0.16] dark:via-background/90 dark:to-background/80 flex h-10 shrink-0 items-end justify-between gap-1 border-b bg-gradient-to-r pl-1.5 pr-1.5">
                      <div className="mb-[3px] flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          disabled={!canGoBack}
                          onClick={() => stepTabHistory(topWin.id, activeTab.id, -1)}
                          aria-label={resolvedLabels.backHistory}
                          className="focus-ring text-muted-foreground hover:bg-background/75 hover:text-foreground grid h-7 w-7 place-items-center rounded-lg disabled:pointer-events-none disabled:opacity-35"
                        >
                          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2">
                            <path d="m15 18-6-6 6-6" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          disabled={!canGoForward}
                          onClick={() => stepTabHistory(topWin.id, activeTab.id, 1)}
                          aria-label={resolvedLabels.forwardHistory}
                          className="focus-ring text-muted-foreground hover:bg-background/75 hover:text-foreground grid h-7 w-7 place-items-center rounded-lg disabled:pointer-events-none disabled:opacity-35"
                        >
                          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2">
                            <path d="m9 18 6-6-6-6" />
                          </svg>
                        </button>
                        <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border/75" />
                      </div>

                      <div className="flex min-w-0 flex-1 items-end">
                        <div className="nya-deck-scroll -mb-px flex min-w-0 items-end overflow-x-auto px-2 pt-1.5">
                          {topWin.tabs.map((tab) => {
                            const href = tab.history[tab.historyIndex] ?? "/";
                            const item = resolveMatchedItem(href);
                            const isCurrent = tab.id === activeTab.id;
                            return (
                              <div
                                key={tab.id}
                                data-wt-tab="true"
                                data-active={isCurrent ? "true" : "false"}
                                className={cn(
                                  "relative inline-flex h-[34px] shrink-0 items-center gap-1 rounded-t-[10px] border border-b-0 pl-2.5 pr-2 text-xs font-medium transition-colors",
                                  isCurrent
                                    ? "nya-wt-tab-active z-10 border-border/75 bg-card text-foreground"
                                    : "border-transparent text-muted-foreground hover:bg-background/50 hover:text-foreground"
                                )}
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMobileRouteMenu(null);
                                    if (!isCurrent) selectTabInWindow(topWin.id, tab.id);
                                  }}
                                  className="inline-flex items-center gap-1.5"
                                >
                                  {item?.icon && <span className={cn("shrink-0 [&>svg]:h-3.5 [&>svg]:w-3.5", isCurrent && "text-primary")}>{item.icon}</span>}
                                  <span className="max-w-28 truncate">{item?.label ?? href}</span>
                                </button>
                              </div>
                            );
                          })}
                        </div>
                        <div className="mb-[3px] ml-0.5 inline-flex h-7 shrink-0 items-center">
                          <button
                            type="button"
                            onClick={() => addTabToWindow(topWin.id)}
                            aria-label={resolvedLabels.newTab}
                            className="text-muted-foreground hover:bg-background/70 hover:text-foreground grid h-7 w-7 place-items-center rounded-l-lg text-sm transition-colors"
                          >
                            +
                          </button>
                          <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-border/70" />
                          <button
                            type="button"
                            aria-haspopup="listbox"
                            aria-expanded={mobileRouteMenu?.winId === topWin.id}
                            aria-label={resolvedLabels.switchRoute}
                            onClick={(event) => {
                              const trigger = event.currentTarget;
                              setMobileRouteMenu((prev) =>
                                prev && prev.winId === topWin.id
                                  ? null
                                  : { winId: topWin.id, rect: trigger.getBoundingClientRect(), triggerEl: trigger }
                              );
                            }}
                            className={cn(
                              "grid h-7 w-6 place-items-center rounded-r-lg transition-colors",
                              mobileRouteMenu?.winId === topWin.id
                                ? "bg-primary/15 text-primary"
                                : "text-muted-foreground hover:bg-background/70 hover:text-foreground"
                            )}
                          >
                            <svg
                              aria-hidden="true"
                              viewBox="0 0 24 24"
                              className={cn("h-3.5 w-3.5 transition-transform duration-200", mobileRouteMenu?.winId === topWin.id && "rotate-180")}
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.2"
                            >
                              <path d="m6 9 6 6 6-6" />
                            </svg>
                          </button>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => closeWindow(topWin.id)}
                        aria-label={resolvedLabels.closeWindow}
                        className="text-muted-foreground hover:bg-destructive hover:text-destructive-foreground mb-[3px] grid h-7 w-7 shrink-0 place-items-center rounded-lg text-sm"
                      >
                        ×
                      </button>
                    </div>
                    {mobileRouteMenu && mobileRouteMenu.winId === topWin.id && (
                      <TabRoutePopover
                        anchorRect={mobileRouteMenu.rect}
                        value={activeMatchedHref}
                        ariaLabel={resolvedLabels.switchRoute}
                        options={routeOptions}
                        triggerEl={mobileRouteMenu.triggerEl}
                        onSelect={(next) => selectTabRoute(topWin.id, activeTab.id, next)}
                        onClose={() => setMobileRouteMenu(null)}
                      />
                    )}
                    <WindowSubPane
                      tab={activeTab}
                      isSplitMode={false}
                      isSlotFocused
                      onFocusSlot={() => undefined}
                      onInternalHrefChange={(next) =>
                        handleInternalTabHrefChange(topWin.id, activeTab.id, next)
                      }
                      renderContent={renderPaneContent}
                    />
                  </div>
                );
              })()}
            </div>
          ) : null
        ) : (
          <div className="pointer-events-none absolute inset-0 z-10">
            {(() => {
              const rankById = new Map(activeSpace.windows.map((w, idx) => [w.id, idx]));
              // Keep DOM order stable by id so focusing a background window updates z-index
              // without moving its DOM node (which cancels click events and resets scroll).
              const stableWindows = [...activeSpace.windows].sort((a, b) => a.id.localeCompare(b.id));
              return stableWindows.map((win) => {
                if (win.minimized) return null;
                const rankZ = Math.min(28, 10 + (rankById.get(win.id) ?? 0));
                return (
                  <FloatingWindowCard
                    key={win.id}
                    win={win}
                    bounds={bounds}
                    maxBounds={maxBounds}
                  snapSplitRatio={activeSnapRatio}
                  isCoupledResizing={snapGroupResizing && win.snapped !== null}
                  isPairedSnap={isSnapPairUnoccluded && win.snapped !== null}
                  hasMultipleWindows={visibleWindows.length > 1}
                  enterFrom={enterFrom}
                  attentionTick={attentionCounters[win.id] ?? 0}
                  canvasRectGetter={() => {
                    const rect = canvasRef.current?.getBoundingClientRect();
                    return rect && rect.width > 0 && rect.height > 0 ? rect : null;
                  }}
                  zIndex={rankZ}
                  isFocused={win.id === topFocusedWindowId}
                  routeOptions={routeOptions}
                  resolveMatchedItem={resolveMatchedItem}
                  labels={resolvedLabels}
                  onFocus={() => focusWindow(win.id)}
                  onAddTab={() => addTabToWindow(win.id)}
                  onSelectTab={(tabId) => selectTabInWindow(win.id, tabId)}
                  onCloseTab={(tabId) => closeTabInWindow(win.id, tabId)}
                  onDetachTab={(tabId) => detachTabToNewWindow(win.id, tabId)}
                  onToggleSplit={() => toggleSplitInWindow(win.id)}
                  onSelectTabRoute={(tabId, next) => selectTabRoute(win.id, tabId, next)}
                  onInternalTabHrefChange={(tabId, next) => handleInternalTabHrefChange(win.id, tabId, next)}
                  onStepTabHistory={(tabId, delta) => stepTabHistory(win.id, tabId, delta)}
                  onMinimize={() => minimizeWindow(win.id)}
                  onToggleMaximize={() => toggleMaximizeWindow(win.id)}
                  onClose={() => closeWindow(win.id)}
                  onUpdateWindow={(updater) => {
                    const ownerSpaceId = activeSpace.id;
                    setSpaces((prev) =>
                      prev.map((space) =>
                        space.id === ownerSpaceId
                          ? {
                              ...space,
                              windows: space.windows.map((item) =>
                                item.id === win.id ? updater(item) : item
                              ),
                            }
                          : space
                      )
                    );
                  }}
                  onCoupledSnapRatioChange={setActiveSpaceSnapRatio}
                  onCoupledSnapResizeActiveChange={setSnapGroupResizing}
                  onSnapPreviewChange={setSnapPreview}
                  renderContent={renderPaneContent}
                />
                );
              });
            })()}

            {/* Windows 11-style Coupled Snap Split Divider Handle */}
            {hasSnapPair && (
              <div
                role="separator"
                tabIndex={0}
                aria-orientation="vertical"
                aria-label={resolvedLabels.resizeSnapGroup}
                aria-valuemin={20}
                aria-valuemax={80}
                aria-valuenow={Math.round(activeSnapRatio * 100)}
                title={resolvedLabels.resizeSnapGroup}
                onDoubleClick={() => setActiveSpaceSnapRatio(0.5)}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.stopPropagation();
                  promoteSnapPair();
                  snapDividerDragRef.current = { pointerId: event.pointerId };
                  setSnapGroupResizing(true);
                  safeSetPointerCapture(event.currentTarget, event.pointerId);
                }}
                onPointerMove={(event) => {
                  if (
                    !snapDividerDragRef.current ||
                    snapDividerDragRef.current.pointerId !== event.pointerId
                  ) {
                    return;
                  }
                  const canvasRect = canvasRef.current?.getBoundingClientRect();
                  const usable = Math.max(MIN_WIN_WIDTH * 2, bounds.width - SNAP_PAIR_GAP);
                  if (canvasRect && canvasRect.width > 0) {
                    const localX = event.clientX - canvasRect.left - bounds.x;
                    setActiveSpaceSnapRatio((localX - SNAP_PAIR_GAP / 2) / Math.max(1, usable));
                  }
                }}
                onPointerUp={(event) => {
                  if (
                    !snapDividerDragRef.current ||
                    snapDividerDragRef.current.pointerId !== event.pointerId
                  ) {
                    return;
                  }
                  snapDividerDragRef.current = null;
                  setSnapGroupResizing(false);
                  safeReleasePointerCapture(event.currentTarget, event.pointerId);
                }}
                onPointerCancel={(event) => {
                  snapDividerDragRef.current = null;
                  setSnapGroupResizing(false);
                  safeReleasePointerCapture(event.currentTarget, event.pointerId);
                }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                    event.preventDefault();
                    const delta = event.key === "ArrowLeft" ? -0.04 : 0.04;
                    setActiveSpaceSnapRatio(activeSnapRatio + delta);
                  } else if (event.key === "Enter" || event.key === "Home") {
                    event.preventDefault();
                    setActiveSpaceSnapRatio(0.5);
                  }
                }}
                style={{
                  zIndex: snapDividerZ,
                  left: `${snapLeftRect.x + snapLeftRect.width}px`,
                  top: `${bounds.y}px`,
                  width: `${SNAP_PAIR_GAP}px`,
                  height: `${bounds.height}px`,
                }}
                className="nya-cursor-col-split focus-ring group pointer-events-auto absolute flex select-none items-center justify-center"
              >
                <span
                  className={cn(
                    "rounded-full transition-all duration-150",
                    snapGroupResizing
                      ? "bg-primary h-20 w-1.5 opacity-100 shadow-[0_0_16px_hsl(var(--primary)/0.65)]"
                      : "bg-primary h-12 w-1 opacity-0 group-hover:h-16 group-hover:w-1.5 group-hover:opacity-100 group-hover:shadow-[0_0_14px_hsl(var(--primary)/0.5)]"
                  )}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
});
DeckWorkspace.displayName = "DeckWorkspace";
