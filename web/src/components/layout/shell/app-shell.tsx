import * as React from "react";
import {
  ChevronDown,
  LayoutGrid,
  Menu,
  PanelBottom,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  PanelTop,
  Search,
  X,
} from "lucide-react";
import { CursorAura, ScrollToTop } from "@nayaccr/ui";
import {
  DeckWorkspace,
  type AppShellPaneRenderProps,
  type DeckWorkspaceHandle,
  type DeckWorkspaceLabels,
} from "@/components/layout/shell/deck-workspace";
import { cn } from "@/lib/utils";
import {
  findActiveChild,
  flattenGroups,
  groupChildren,
  hasChildren,
  isItemActive,
  matchHref,
  type ShellLayoutMode,
  type ShellNavChild,
  type ShellNavGroup,
  type ShellNavItem,
  type ShellWorkspaceMode,
} from "@/components/layout/shell/nav-model";
import { NavSubmenu, type SubmenuAnchor, type SubmenuPlacement } from "@/components/layout/shell/nav-submenu";

export interface ShellBranding {
  appName: string;
  subtitle?: string;
  logoUrl?: string;
  logoFallback?: string;
}

export interface ShellLinkProps {
  href: string;
  className?: string;
  title?: string;
  "aria-label"?: string;
  "aria-current"?: "page";
  "aria-haspopup"?: "menu";
  "data-dock-lit"?: "true";
  "data-submenu-href"?: string;
  "data-scrub-highlight"?: "true";
  onClick?: (event: React.MouseEvent<HTMLAnchorElement>) => void;
  children: React.ReactNode;
}

export interface ShellLabels {
  workspace?: string;
  collapseSidebar?: string;
  expandSidebar?: string;
  openNavigation?: string;
  closeNavigation?: string;
  openDirectory?: string;
  directoryTitle?: string;
  directorySearchPlaceholder?: string;
  directoryEmpty?: string;
  backToTop?: string;
  layoutModeLabel?: string;
  layoutNames?: Partial<Record<ShellLayoutMode, string>>;
  toggleSubmenu?: string;
  submenuOpen?: string;
  submenuHint?: string;
  dockItemHint?: string;
}

export interface ShellContextValue {
  layout: ShellLayoutMode;
  setLayout: (next: ShellLayoutMode) => void;
  workspaceMode: ShellWorkspaceMode;
  setWorkspaceMode: (next: ShellWorkspaceMode) => void;
  toggleWorkspaceMode: () => void;
  spawnDeckWindow: (href: string) => void;
  headerToolbarSlot: HTMLDivElement | null;
  headerDescriptionSlot: HTMLDivElement | null;
  isTopbarStacked: boolean;
  hasHeaderToolbar: boolean;
  setHasHeaderToolbar: React.Dispatch<React.SetStateAction<boolean>>;
}

const ShellContext = React.createContext<ShellContextValue | null>(null);

export function useNyaShell(): ShellContextValue | null {
  return React.useContext(ShellContext);
}

export interface NyaAppShellProps {
  branding: ShellBranding;
  groups: ReadonlyArray<ShellNavGroup>;
  pathname: string;
  onNavigate?: (href: string) => void;
  renderLink: (props: ShellLinkProps) => React.ReactNode;
  renderPane?: (props: AppShellPaneRenderProps) => React.ReactNode;
  defaultLayout?: ShellLayoutMode;
  allowedLayouts?: ReadonlyArray<ShellLayoutMode>;
  maxDockItems?: number;
  layoutStorageKey?: string;
  sidebarStorageKey?: string;
  workspaceStorageKey?: string;
  deckStorageKey?: string;
  actions?: React.ReactNode;
  mobileDrawerTools?: React.ReactNode;
  footer?: React.ReactNode;
  labels?: ShellLabels;
  deckLabels?: DeckWorkspaceLabels;
  children: React.ReactNode;
}

const DEFAULT_LAYOUTS: ReadonlyArray<ShellLayoutMode> = ["sidebar", "topbar", "dock"];
const DOCK_COMPACT_BREAKPOINT = 900;
const LONG_PRESS_MS = 380;
const EXPANDED_STORAGE_KEY = "nya.shell.sidebar-expanded";

/** Measures an element's layout box relative to `container` (immune to CSS hover/entry transforms). */
function measureRelativeTo(el: HTMLElement, container: HTMLElement) {
  let x = 0;
  let y = 0;
  let node: HTMLElement | null = el;
  while (node && node !== container) {
    x += node.offsetLeft;
    y += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  if (node === container) {
    return { x, y, width: el.offsetWidth, height: el.offsetHeight };
  }
  const er = el.getBoundingClientRect();
  const cr = container.getBoundingClientRect();
  return {
    x: er.left - cr.left - container.clientLeft,
    y: er.top - cr.top - container.clientTop,
    width: er.width,
    height: er.height,
  };
}

type Target = ShellNavItem | ShellNavChild;

function BrandBlock({
  branding,
  size,
  showWordmark = true,
  showSubtitle = true,
  large = false,
  compact = false,
}: {
  branding: ShellBranding;
  size: number;
  showWordmark?: boolean;
  showSubtitle?: boolean;
  large?: boolean;
  /** Hide the wordmark on narrow phones where the action bar needs the room. */
  compact?: boolean;
}) {
  const [failed, setFailed] = React.useState(false);
  return (
    <span className="inline-flex min-w-0 items-center gap-2.5">
      {branding.logoUrl && !failed ? (
        <img
          src={branding.logoUrl}
          alt={branding.appName}
          style={{ width: size, height: size }}
          onError={() => setFailed(true)}
          className="shrink-0 rounded-xl object-contain"
        />
      ) : (
        <span
          style={{ width: size, height: size }}
          aria-hidden="true"
          className="grid shrink-0 place-items-center rounded-xl bg-primary text-base font-bold text-primary-foreground shadow-[0_6px_18px_-6px_hsl(var(--primary)/0.6)]"
        >
          {branding.logoFallback || branding.appName.slice(0, 1).toUpperCase()}
        </span>
      )}
      {showWordmark && (
        <span className={cn("min-w-0", compact && "hidden sm:block")}>
          <span
            className={cn(
              "block truncate font-semibold tracking-wide text-primary",
              large ? "text-lg leading-6" : "text-sm"
            )}
          >
            {branding.appName}
          </span>
          {showSubtitle && branding.subtitle && (
            <span className="block truncate text-[10.5px] uppercase tracking-[0.16em] text-muted-foreground">
              {branding.subtitle}
            </span>
          )}
        </span>
      )}
    </span>
  );
}

export function NyaAppShell({
  branding,
  groups,
  pathname,
  onNavigate,
  renderLink,
  renderPane,
  defaultLayout = "sidebar",
  allowedLayouts = DEFAULT_LAYOUTS,
  maxDockItems,
  layoutStorageKey = "nya.shell.layout",
  sidebarStorageKey = "nya.shell.sidebar-collapsed",
  workspaceStorageKey = "nya.shell.workspace-mode",
  deckStorageKey = "nya.shell.deck",
  actions,
  mobileDrawerTools,
  footer,
  labels,
  deckLabels,
  children,
}: NyaAppShellProps) {
  const [layout, setLayoutState] = React.useState<ShellLayoutMode>(defaultLayout);
  const [workspaceMode, setWorkspaceModeState] = React.useState<ShellWorkspaceMode>("classic");
  const [collapsed, setCollapsed] = React.useState(false);
  const [expandedMap, setExpandedMap] = React.useState<Record<string, boolean>>({});
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [directoryOpen, setDirectoryOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [cursor, setCursor] = React.useState(0);
  const [submenu, setSubmenu] = React.useState<SubmenuAnchor | null>(null);
  const [headerToolbarSlot, setHeaderToolbarSlot] = React.useState<HTMLDivElement | null>(null);
  const [headerDescriptionSlot, setHeaderDescriptionSlot] = React.useState<HTMLDivElement | null>(null);
  const [hasHeaderToolbar, setHasHeaderToolbar] = React.useState(false);
  const [isDesktopLg, setIsDesktopLg] = React.useState<boolean>(() =>
    typeof window !== "undefined" ? window.matchMedia("(min-width: 1024px)").matches : true
  );
  const [isSmUp, setIsSmUp] = React.useState<boolean>(() =>
    typeof window !== "undefined" ? window.matchMedia("(min-width: 640px)").matches : true
  );
  const [isPortrait, setIsPortrait] = React.useState<boolean>(() =>
    typeof window !== "undefined" ? window.matchMedia("(orientation: portrait)").matches : false
  );
  const searchRef = React.useRef<HTMLInputElement>(null);
  const deckRef = React.useRef<DeckWorkspaceHandle>(null);
  const isDeck = workspaceMode === "deck";
  const isTopbarStacked = !isDesktopLg || isPortrait;

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const mqLg = window.matchMedia("(min-width: 1024px)");
    const mqSm = window.matchMedia("(min-width: 640px)");
    const mqPortrait = window.matchMedia("(orientation: portrait)");
    const sync = () => {
      setIsDesktopLg(mqLg.matches);
      setIsSmUp(mqSm.matches);
      setIsPortrait(mqPortrait.matches);
    };
    sync();
    mqLg.addEventListener("change", sync);
    mqSm.addEventListener("change", sync);
    mqPortrait.addEventListener("change", sync);
    return () => {
      mqLg.removeEventListener("change", sync);
      mqSm.removeEventListener("change", sync);
      mqPortrait.removeEventListener("change", sync);
    };
  }, []);

  const L = {
    workspace: labels?.workspace ?? "Workspace",
    collapseSidebar: labels?.collapseSidebar ?? "Collapse sidebar",
    expandSidebar: labels?.expandSidebar ?? "Expand sidebar",
    openNavigation: labels?.openNavigation ?? "Open navigation",
    closeNavigation: labels?.closeNavigation ?? "Close",
    openDirectory: labels?.openDirectory ?? "Directory",
    directoryTitle: labels?.directoryTitle ?? "Quick navigation",
    directorySearchPlaceholder: labels?.directorySearchPlaceholder ?? "Search pages...",
    directoryEmpty: labels?.directoryEmpty ?? "No matching pages",
    backToTop: labels?.backToTop ?? "Back to top",
    layoutModeLabel: labels?.layoutModeLabel ?? "Switch layout",
    layoutNames: {
      sidebar: labels?.layoutNames?.sidebar ?? "Sidebar",
      topbar: labels?.layoutNames?.topbar ?? "Top bar",
      dock: labels?.layoutNames?.dock ?? "Dock",
    } as Record<ShellLayoutMode, string>,
    toggleSubmenu: labels?.toggleSubmenu ?? "Toggle sub-menu",
    submenuOpen: labels?.submenuOpen ?? "Open",
    submenuHint: labels?.submenuHint ?? "",
    dockItemHint: labels?.dockItemHint ?? "",
  };

  // ---------------------------------------------------------------------------
  // Persistence
  // ---------------------------------------------------------------------------
  React.useEffect(() => {
    try {
      const storedLayout = window.localStorage.getItem(layoutStorageKey) as ShellLayoutMode | null;
      setLayoutState(
        storedLayout && allowedLayouts.includes(storedLayout)
          ? storedLayout
          : allowedLayouts.includes(defaultLayout)
            ? defaultLayout
            : (allowedLayouts[0] ?? "sidebar")
      );
      const storedWs = window.localStorage.getItem(workspaceStorageKey);
      if (storedWs === "classic" || storedWs === "deck") setWorkspaceModeState(storedWs);
      setCollapsed(window.localStorage.getItem(sidebarStorageKey) === "true");
      const rawExpanded = window.localStorage.getItem(EXPANDED_STORAGE_KEY);
      if (rawExpanded) setExpandedMap(JSON.parse(rawExpanded) as Record<string, boolean>);
    } catch {
      /* ignore storage errors */
    }
  }, [allowedLayouts, defaultLayout, layoutStorageKey, sidebarStorageKey, workspaceStorageKey]);

  React.useEffect(() => {
    setMobileOpen(false);
    setDirectoryOpen(false);
    setSubmenu(null);
    setQuery("");
    setCursor(0);
    if (!isDeck) window.scrollTo(0, 0);
  }, [isDeck, pathname]);

  React.useEffect(() => setCursor(0), [query, directoryOpen]);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setDirectoryOpen((prev) => !prev);
      } else if (event.key === "Escape") {
        setDirectoryOpen(false);
        setMobileOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  React.useEffect(() => {
    if (!directoryOpen) return undefined;
    const timer = window.setTimeout(() => searchRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [directoryOpen]);

  const setLayout = React.useCallback(
    (next: ShellLayoutMode) => {
      setLayoutState(next);
      setSubmenu(null);
      try {
        window.localStorage.setItem(layoutStorageKey, next);
      } catch {
        /* ignore */
      }
    },
    [layoutStorageKey]
  );

  const setWorkspaceMode = React.useCallback(
    (next: ShellWorkspaceMode) => {
      setWorkspaceModeState(next);
      try {
        window.localStorage.setItem(workspaceStorageKey, next);
      } catch {
        /* ignore */
      }
    },
    [workspaceStorageKey]
  );

  const toggleWorkspaceMode = React.useCallback(() => {
    setWorkspaceMode(workspaceMode === "deck" ? "classic" : "deck");
  }, [setWorkspaceMode, workspaceMode]);

  const spawnDeckWindow = React.useCallback(
    (href: string) => {
      if (workspaceMode !== "deck") {
        setWorkspaceMode("deck");
        window.setTimeout(() => deckRef.current?.spawnWindow(href), 0);
        return;
      }
      deckRef.current?.spawnWindow(href);
    },
    [setWorkspaceMode, workspaceMode]
  );

  const contextValue = React.useMemo<ShellContextValue>(
    () => ({
      layout,
      setLayout,
      workspaceMode,
      setWorkspaceMode,
      toggleWorkspaceMode,
      spawnDeckWindow,
      headerToolbarSlot,
      headerDescriptionSlot,
      isTopbarStacked,
      hasHeaderToolbar,
      setHasHeaderToolbar,
    }),
    [
      hasHeaderToolbar,
      headerDescriptionSlot,
      headerToolbarSlot,
      isTopbarStacked,
      layout,
      setLayout,
      setWorkspaceMode,
      spawnDeckWindow,
      toggleWorkspaceMode,
      workspaceMode,
    ]
  );

  const cycleLayout = () => {
    if (allowedLayouts.length <= 1) return;
    const idx = allowedLayouts.indexOf(layout);
    setLayout(allowedLayouts[(idx + 1) % allowedLayouts.length] ?? defaultLayout);
  };

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    setSubmenu(null);
    try {
      window.localStorage.setItem(sidebarStorageKey, String(next));
    } catch {
      /* ignore */
    }
  };

  const isExpanded = (item: ShellNavItem) => expandedMap[item.href] ?? isItemActive(pathname, item);
  const toggleExpanded = (item: ShellNavItem) => {
    setExpandedMap((prev) => {
      const next = { ...prev, [item.href]: !(prev[item.href] ?? isItemActive(pathname, item)) };
      try {
        window.localStorage.setItem(EXPANDED_STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  // ---------------------------------------------------------------------------
  // Derived navigation models
  // ---------------------------------------------------------------------------
  const flatItems = React.useMemo(() => groups.flatMap((group) => group.items), [groups]);
  const flatGroups = React.useMemo(() => flattenGroups(groups), [groups]);
  const activeItem = React.useMemo(() => flatItems.find((item) => isItemActive(pathname, item)), [flatItems, pathname]);
  const activeChild = activeItem ? findActiveChild(pathname, activeItem) : undefined;
  const showChildCrumb = Boolean(activeChild && activeChild.href !== activeItem?.href);
  // Switching between sub-pages of the same parent keeps the page stage mounted; only the inner content animates.
  const stageKey = activeItem && activeChild ? activeItem.href : pathname;

  const dockShellRef = React.useRef<HTMLDivElement>(null);
  const dockBarRef = React.useRef<HTMLDivElement>(null);
  const dockFooterRef = React.useRef<HTMLDivElement>(null);
  const sideNavRef = React.useRef<HTMLElement>(null);
  const deckHostRef = React.useRef<HTMLElement>(null);
  const deckHeaderRef = React.useRef<HTMLElement | null>(null);
  const setDeckHeaderRef = React.useCallback((el: HTMLElement | null) => {
    deckHeaderRef.current = el;
  }, []);
  const deckHeaderLeftRef = React.useRef<HTMLDivElement>(null);
  const deckHeaderRightRef = React.useRef<HTMLDivElement>(null);

  // Keep the current (possibly nested) sidebar entry visible inside the scrollable rail.
  React.useEffect(() => {
    if (layout !== "sidebar" || collapsed) return undefined;
    const timer = window.setTimeout(() => {
      const nav = sideNavRef.current;
      if (!nav) return;
      const current = Array.from(nav.querySelectorAll<HTMLElement>('[aria-current="page"]')).pop();
      if (!current) return;
      const navRect = nav.getBoundingClientRect();
      const rect = current.getBoundingClientRect();
      if (rect.bottom > navRect.bottom - 12) nav.scrollTop += rect.bottom - navRect.bottom + 48;
      else if (rect.top < navRect.top + 12) nav.scrollTop -= navRect.top - rect.top + 48;
    }, 320);
    return () => window.clearTimeout(timer);
  }, [collapsed, layout, pathname]);
  const singleRowDockWidthRef = React.useRef(0);
  const [dockOverflow, setDockOverflow] = React.useState(false);
  const [isCompactDockViewport, setIsCompactDockViewport] = React.useState(() =>
    typeof window !== "undefined" ? window.innerWidth <= DOCK_COMPACT_BREAKPOINT : false
  );

  const dockModel = React.useMemo(() => {
    const pinned = flatItems.filter((item) => item.dock);
    const resolvedMax = Math.max(1, maxDockItems ?? (pinned.length > 0 ? 8 : 4));
    const primary = (pinned.length > 0 ? pinned : (groups[0]?.items ?? flatItems)).slice(0, resolvedMax);
    const activeGroup = groups.find((group) => group.items.some((item) => isItemActive(pathname, item)));
    const isContextual = !isDeck && Boolean(activeItem) && !primary.some((item) => item.href === activeItem?.href);
    const primaryHrefs = new Set(primary.map((item) => item.href));
    const contextualItems =
      isContextual && activeItem
        ? activeGroup && activeGroup.items.length > 0
          ? activeGroup.items.filter((item) => !primaryHrefs.has(item.href))
          : [activeItem]
        : [];
    const compactControlCount = primary.length + (isContextual ? 1 : 0) + 1;
    const dockCols = Math.max(2, Math.ceil(compactControlCount / 2));
    const oddRow2StartIdx = compactControlCount >= 3 && compactControlCount % 2 === 1 ? dockCols : -1;
    const compactMaxWidth = dockCols <= 2 ? "20.5rem" : dockCols === 3 ? "28rem" : "35rem";
    return { primary, isContextual, contextualItems, compactControlCount, dockCols, oddRow2StartIdx, compactMaxWidth };
  }, [activeItem, flatItems, groups, isDeck, maxDockItems, pathname]);

  React.useEffect(() => {
    singleRowDockWidthRef.current = 0;
  }, [dockModel.compactControlCount, dockModel.primary.length, isDeck, layout, pathname]);

  React.useEffect(() => {
    if (layout !== "dock") {
      setDockOverflow(false);
      return undefined;
    }
    const evaluate = () => {
      const vw = window.innerWidth;
      const compact = vw <= DOCK_COMPACT_BREAKPOINT;
      setIsCompactDockViewport(compact);
      if (compact) {
        setDockOverflow(false);
        return;
      }
      const bar = dockBarRef.current;
      if (!bar) return;
      const available = Math.max(0, vw - 24);
      setDockOverflow((prev) => {
        if (!prev) {
          const natural = Math.max(bar.scrollWidth, Math.ceil(bar.getBoundingClientRect().width));
          if (natural > 0) singleRowDockWidthRef.current = natural;
          return natural > available;
        }
        const required = singleRowDockWidthRef.current;
        return required > 0 && available < required + 16;
      });
    };
    evaluate();
    window.addEventListener("resize", evaluate, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && dockBarRef.current) {
      observer = new ResizeObserver(evaluate);
      observer.observe(dockBarRef.current);
    }
    return () => {
      window.removeEventListener("resize", evaluate);
      observer?.disconnect();
    };
  }, [dockModel.compactControlCount, dockModel.primary.length, isDeck, layout, pathname]);

  const filteredGroups = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return flatGroups;
    return flatGroups
      .map((group) => ({
        ...group,
        items: group.items.filter(
          (item) =>
            item.label.toLowerCase().includes(q) ||
            (item.description || "").toLowerCase().includes(q) ||
            item.href.toLowerCase().includes(q)
        ),
      }))
      .filter((group) => group.items.length > 0);
  }, [flatGroups, query]);
  const filteredFlat = React.useMemo(() => filteredGroups.flatMap((group) => group.items), [filteredGroups]);

  // ---------------------------------------------------------------------------
  // Sub-menu gestures:
  // - Single tap / click navigates immediately (0ms), sliding pill tracks real route only.
  // - Desktop mouse hover or right-click opens the floating sub-menu.
  // - Mobile / pointer long-press opens the menu in iOS-style drag-to-confirm mode:
  //   slide onto an item and release to jump directly, release on anchor to keep open,
  //   or slide outside to cancel.
  // ---------------------------------------------------------------------------
  const hoverOpenTimer = React.useRef<number | null>(null);
  const hoverCloseTimer = React.useRef<number | null>(null);
  const pressTimer = React.useRef<number | null>(null);
  const pressFired = React.useRef(false);
  const suppressClickUntil = React.useRef(0);
  const pressStart = React.useRef({ x: 0, y: 0 });
  const submenuPanelRef = React.useRef<HTMLDivElement>(null);
  const scrubCleanupRef = React.useRef<(() => void) | null>(null);
  const scrubRef = React.useRef<{
    pointerId: number;
    startRect: DOMRect;
    highlightedHref: string | null;
  } | null>(null);
  const [scrubHref, setScrubHref] = React.useState<string | null>(null);
  const litDockHref = isDeck ? null : (activeItem?.href ?? null);

  // Sliding primary background pill that glides across Dock items on route switch or tap.
  const [dockPill, setDockPill] = React.useState<{
    x: number;
    y: number;
    width: number;
    height: number;
    radius: string;
    visible: boolean;
    animated: boolean;
  }>({ x: 0, y: 0, width: 0, height: 0, radius: "9999px", visible: false, animated: false });

  React.useLayoutEffect(() => {
    if (layout !== "dock" || isDeck) {
      setDockPill((prev) => (prev.visible ? { ...prev, visible: false, animated: false } : prev));
      return undefined;
    }
    const bar = dockBarRef.current;
    if (!bar) return undefined;

    const sync = (allowAnimate: boolean) => {
      const target = bar.querySelector<HTMLElement>('[data-dock-lit="true"]');
      if (!target) {
        setDockPill((prev) => (prev.visible ? { ...prev, visible: false, animated: false } : prev));
        return;
      }
      const box = measureRelativeTo(target, bar);
      if (box.width <= 0 || box.height <= 0) return;
      const radius = window.getComputedStyle(target).borderRadius || "9999px";
      setDockPill((prev) => {
        if (
          prev.visible &&
          Math.abs(prev.x - box.x) < 0.5 &&
          Math.abs(prev.y - box.y) < 0.5 &&
          Math.abs(prev.width - box.width) < 0.5 &&
          Math.abs(prev.height - box.height) < 0.5 &&
          prev.radius === radius
        ) {
          return prev;
        }
        return {
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
          radius,
          visible: true,
          animated: allowAnimate && prev.visible,
        };
      });
    };

    sync(true);

    const onResize = () => sync(false);
    window.addEventListener("resize", onResize, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => sync(true));
      observer.observe(bar);
    }
    let cancelled = false;
    void document.fonts?.ready.then(() => {
      if (!cancelled) sync(false);
    });

    return () => {
      cancelled = true;
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
    };
  }, [
    activeChild?.label,
    dockModel.isContextual,
    dockOverflow,
    isCompactDockViewport,
    isDeck,
    layout,
    litDockHref,
    pathname,
    showChildCrumb,
  ]);

  // Merge DeckWorkspace's space tabs & window manager into the h-16 top header when space allows.
  React.useLayoutEffect(() => {
    const host = deckHostRef.current;
    const clear = () => {
      if (!host) return;
      delete host.dataset.deckMergedHeader;
      delete host.dataset.deckHasLogo;
      host.style.removeProperty("--ng-deck-strip-left");
      host.style.removeProperty("--ng-deck-strip-right");
      host.style.removeProperty("--ng-deck-strip-height");
    };

    if (!isDeck || !host || (layout !== "dock" && layout !== "sidebar")) {
      clear();
      return undefined;
    }

    const headerEl = deckHeaderRef.current;
    const rightEl = deckHeaderRightRef.current;
    const leftEl = layout === "dock" ? deckHeaderLeftRef.current : null;
    if (!headerEl || !rightEl) {
      clear();
      return undefined;
    }

    const sync = () => {
      const headerRect = headerEl.getBoundingClientRect();
      const rightRect = rightEl.getBoundingClientRect();
      if (headerRect.width < 1 || headerRect.height < 1 || rightRect.width < 1) {
        host.dataset.deckMergedHeader = "false";
        delete host.dataset.deckHasLogo;
        return;
      }

      const hasLogo = layout === "dock" && Boolean(leftEl);
      let leftPx = 24;
      if (hasLogo && leftEl) {
        const leftRect = leftEl.getBoundingClientRect();
        leftPx = Math.max(12, Math.round(leftRect.right - headerRect.left + 16));
      }
      const rightPx = Math.max(12, Math.round(headerRect.right - rightRect.left + 14));
      const availableCenter = headerRect.width - leftPx - rightPx;

      if (availableCenter < 272) {
        host.dataset.deckMergedHeader = "false";
        delete host.dataset.deckHasLogo;
        return;
      }

      host.dataset.deckMergedHeader = "true";
      host.dataset.deckHasLogo = hasLogo ? "true" : "false";
      host.style.setProperty("--ng-deck-strip-left", `${leftPx}px`);
      host.style.setProperty("--ng-deck-strip-right", `${rightPx}px`);
      host.style.setProperty("--ng-deck-strip-height", `${Math.round(headerRect.height)}px`);
    };

    sync();

    window.addEventListener("resize", sync, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(sync);
      observer.observe(headerEl);
      observer.observe(rightEl);
      if (leftEl) observer.observe(leftEl);
    }
    let cancelled = false;
    void document.fonts?.ready.then(() => {
      if (!cancelled) sync();
    });

    return () => {
      cancelled = true;
      window.removeEventListener("resize", sync);
      observer?.disconnect();
      clear();
    };
  }, [collapsed, isDeck, layout]);

  // Footer-aware Dock elevation:
  // - Floats cleanly at 22px while scrolling content (or over Deck windows).
  // - Whenever the footer enters view (desktop or mobile), smoothly rises to rest 16px above the footer's top border.
  React.useEffect(() => {
    const shellEl = dockShellRef.current;
    if (layout !== "dock" || !shellEl) {
      if (shellEl) {
        shellEl.style.removeProperty("--ng-dock-bottom");
        shellEl.style.removeProperty("--ng-dock-height");
        delete shellEl.dataset.dockFooterMode;
      }
      return undefined;
    }

    const baseBottom = 22;
    if (isDeck) {
      shellEl.style.setProperty("--ng-dock-bottom", `${baseBottom}px`);
      shellEl.dataset.dockFooterMode = "deck";
      return undefined;
    }

    let raf = 0;
    const update = () => {
      raf = 0;
      const bar = dockBarRef.current;
      const footerWrap = dockFooterRef.current;
      const dockH = bar ? Math.round(bar.getBoundingClientRect().height) : 54;
      shellEl.style.setProperty("--ng-dock-height", `${dockH}px`);
      shellEl.dataset.dockFooterMode = "above";

      if (!footerWrap) {
        shellEl.style.setProperty("--ng-dock-bottom", `${baseBottom}px`);
        return;
      }

      const vh = window.innerHeight;
      const footerRect = footerWrap.getBoundingClientRect();
      const footerIntrusion = Math.max(0, vh - footerRect.top);
      const liftedBottom = footerIntrusion > 0 ? Math.max(baseBottom, Math.ceil(footerIntrusion + 16)) : baseBottom;
      shellEl.style.setProperty("--ng-dock-bottom", `${liftedBottom}px`);
    };

    const schedule = () => {
      if (!raf) raf = window.requestAnimationFrame(update);
    };

    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(schedule);
      if (dockBarRef.current) ro.observe(dockBarRef.current);
      if (dockFooterRef.current) ro.observe(dockFooterRef.current);
      if (document.body) ro.observe(document.body);
    }

    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      ro?.disconnect();
    };
  }, [
    activeChild?.label,
    dockModel.isContextual,
    dockOverflow,
    footer,
    isCompactDockViewport,
    isDeck,
    layout,
    pathname,
  ]);

  const clearTimer = (ref: React.MutableRefObject<number | null>) => {
    if (ref.current !== null) {
      window.clearTimeout(ref.current);
      ref.current = null;
    }
  };

  const stopScrubListeners = React.useCallback(() => {
    if (scrubCleanupRef.current) {
      scrubCleanupRef.current();
      scrubCleanupRef.current = null;
    }
    scrubRef.current = null;
    setScrubHref(null);
  }, []);

  React.useEffect(() => {
    return () => {
      clearTimer(hoverOpenTimer);
      clearTimer(hoverCloseTimer);
      clearTimer(pressTimer);
      stopScrubListeners();
    };
  }, [stopScrubListeners]);

  const navigateTo = React.useCallback(
    (href: string) => {
      if (isDeck) {
        deckRef.current?.spawnWindow(href);
      } else if (onNavigate) {
        onNavigate(href);
      } else {
        window.location.assign(href);
      }
    },
    [isDeck, onNavigate]
  );

  const openSubmenu = React.useCallback(
    (item: ShellNavItem, el: Element, placement: SubmenuPlacement, hover: boolean, scrubbing = false) => {
      clearTimer(hoverCloseTimer);
      setSubmenu({ item, rect: el.getBoundingClientRect(), placement, hover, scrubbing });
    },
    []
  );
  const closeSubmenu = React.useCallback(() => {
    clearTimer(hoverCloseTimer);
    clearTimer(hoverOpenTimer);
    stopScrubListeners();
    setSubmenu(null);
  }, [stopScrubListeners]);
  const scheduleHoverClose = () => {
    clearTimer(hoverOpenTimer);
    clearTimer(hoverCloseTimer);
    hoverCloseTimer.current = window.setTimeout(() => {
      setSubmenu((prev) => (prev?.hover ? null : prev));
    }, 320);
  };

  const resolveTrigger = (target: EventTarget | null): Element | null =>
    (target as Element | null)?.closest?.("a,button") ?? null;

  const isInsideRect = (x: number, y: number, rect: DOMRect, margin: number) =>
    x >= rect.left - margin && x <= rect.right + margin && y >= rect.top - margin && y <= rect.bottom + margin;

  const startScrubSession = (item: ShellNavItem, el: Element, placement: SubmenuPlacement, pointerId: number) => {
    stopScrubListeners();
    const startRect = el.getBoundingClientRect();
    scrubRef.current = { pointerId, startRect, highlightedHref: null };
    setScrubHref(null);
    openSubmenu(item, el, placement, false, true);
    try {
      navigator.vibrate?.(12);
    } catch {
      /* ignore */
    }

    const onWindowPointerMove = (moveEvent: PointerEvent) => {
      const state = scrubRef.current;
      if (!state || moveEvent.pointerId !== state.pointerId) return;
      const hit = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
      const entry = hit?.closest?.("[data-submenu-href]") as HTMLElement | null;
      const panel = submenuPanelRef.current;
      const nextHref = entry && panel && panel.contains(entry) ? entry.getAttribute("data-submenu-href") : null;
      if (nextHref !== state.highlightedHref) {
        state.highlightedHref = nextHref;
        setScrubHref(nextHref);
        if (nextHref) {
          try {
            navigator.vibrate?.(6);
          } catch {
            /* ignore */
          }
        }
      }
    };

    const onWindowPointerUp = (upEvent: PointerEvent) => {
      const state = scrubRef.current;
      if (!state || upEvent.pointerId !== state.pointerId) return;
      const pickedHref = state.highlightedHref;
      const panelRect = submenuPanelRef.current?.getBoundingClientRect() ?? null;
      const nearAnchor = isInsideRect(upEvent.clientX, upEvent.clientY, state.startRect, 48);
      const insidePanel = panelRect ? isInsideRect(upEvent.clientX, upEvent.clientY, panelRect, 14) : false;

      suppressClickUntil.current = Date.now() + 450;
      pressFired.current = false;
      stopScrubListeners();

      if (pickedHref) {
        try {
          navigator.vibrate?.(8);
        } catch {
          /* ignore */
        }
        setSubmenu(null);
        navigateTo(pickedHref);
      } else if (nearAnchor || insidePanel) {
        // Pure long-press and lift on/near the trigger: leave the sub-menu pinned open for tapping.
        setSubmenu((prev) => (prev ? { ...prev, scrubbing: false, hover: false } : null));
      } else {
        // Slid away outside both anchor and menu: cancel cleanly like iOS context menus.
        setSubmenu(null);
      }
    };

    const onWindowPointerCancel = (cancelEvent: PointerEvent) => {
      const state = scrubRef.current;
      if (!state || cancelEvent.pointerId !== state.pointerId) return;
      suppressClickUntil.current = Date.now() + 300;
      pressFired.current = false;
      stopScrubListeners();
      setSubmenu(null);
    };

    const preventTouchScroll = (touchEvent: TouchEvent) => {
      if (touchEvent.cancelable) touchEvent.preventDefault();
    };

    window.addEventListener("pointermove", onWindowPointerMove, true);
    window.addEventListener("pointerup", onWindowPointerUp, true);
    window.addEventListener("pointercancel", onWindowPointerCancel, true);
    window.addEventListener("touchmove", preventTouchScroll, { passive: false });

    scrubCleanupRef.current = () => {
      window.removeEventListener("pointermove", onWindowPointerMove, true);
      window.removeEventListener("pointerup", onWindowPointerUp, true);
      window.removeEventListener("pointercancel", onWindowPointerCancel, true);
      window.removeEventListener("touchmove", preventTouchScroll);
    };
  };

  const submenuGestures = (
    item: ShellNavItem,
    placement: SubmenuPlacement,
    opts: { hover?: boolean } = {}
  ): React.HTMLAttributes<HTMLElement> => {
    if (!hasChildren(item)) {
      if (!item.onPrefetch) return {};
      return {
        onPointerEnter: () => item.onPrefetch?.(),
        onPointerDown: () => item.onPrefetch?.(),
      };
    }
    const handlers: React.HTMLAttributes<HTMLElement> = {
      onPointerDown: (event) => {
        item.onPrefetch?.();
        if (event.pointerType === "mouse" && event.button !== 0) return;
        pressFired.current = false;
        pressStart.current = { x: event.clientX, y: event.clientY };
        const el = resolveTrigger(event.target);
        const pointerId = event.pointerId;
        clearTimer(pressTimer);
        clearTimer(hoverOpenTimer);
        pressTimer.current = window.setTimeout(() => {
          pressTimer.current = null;
          pressFired.current = true;
          if (el) startScrubSession(item, el, placement, pointerId);
        }, LONG_PRESS_MS);
      },
      onPointerMove: (event) => {
        if (pressTimer.current === null) return;
        if (Math.hypot(event.clientX - pressStart.current.x, event.clientY - pressStart.current.y) > 10) {
          clearTimer(pressTimer);
        }
      },
      onPointerUp: () => clearTimer(pressTimer),
      onPointerCancel: () => clearTimer(pressTimer),
      onPointerLeave: () => {
        if (!scrubRef.current) clearTimer(pressTimer);
      },
      onClickCapture: (event) => {
        if (pressFired.current || Date.now() < suppressClickUntil.current) {
          event.preventDefault();
          event.stopPropagation();
          pressFired.current = false;
          return;
        }
        // Normal tap/click navigates immediately (0ms) and dismisses any open flyout.
        if (submenu) closeSubmenu();
      },
      onContextMenu: (event) => {
        const el = resolveTrigger(event.target);
        if (!el) return;
        event.preventDefault();
        if (scrubRef.current) return;
        clearTimer(pressTimer);
        openSubmenu(item, el, placement, false, false);
      },
    };
    if (opts.hover) {
      handlers.onPointerEnter = (event) => {
        item.onPrefetch?.();
        if (event.pointerType !== "mouse" || scrubRef.current) return;
        const el = resolveTrigger(event.target) ?? (event.currentTarget as Element).querySelector("a,button");
        clearTimer(hoverCloseTimer);
        clearTimer(hoverOpenTimer);
        hoverOpenTimer.current = window.setTimeout(() => {
          if (el && !scrubRef.current) openSubmenu(item, el, placement, true, false);
        }, 140);
      };
      handlers.onPointerLeave = (event) => {
        if (!scrubRef.current) clearTimer(pressTimer);
        if (event.pointerType === "mouse") scheduleHoverClose();
      };
    }
    return handlers;
  };

  // ---------------------------------------------------------------------------
  // Rendering helpers
  // ---------------------------------------------------------------------------
  const renderTrigger = (
    target: Target,
    opts: {
      active: boolean;
      className: string;
      title?: string;
      ariaLabel?: string;
      hasSubmenu?: boolean;
      dockLit?: boolean;
      dataSubmenuHref?: string;
      dataScrubHighlight?: boolean;
      onAfterClick?: () => void;
      children: React.ReactNode;
    }
  ) => {
    if (isDeck) {
      return (
        <button
          type="button"
          title={opts.title}
          aria-label={opts.ariaLabel}
          aria-haspopup={opts.hasSubmenu ? "menu" : undefined}
          data-dock-lit={opts.dockLit ? "true" : undefined}
          data-submenu-href={opts.dataSubmenuHref}
          data-scrub-highlight={opts.dataScrubHighlight ? "true" : undefined}
          onClick={(event) => {
            opts.onAfterClick?.();
            if (event.shiftKey) deckRef.current?.openTabInFocusedWindow(target.href);
            else deckRef.current?.spawnWindow(target.href);
          }}
          className={opts.className}
        >
          {opts.children}
        </button>
      );
    }
    return renderLink({
      href: target.href,
      title: opts.title,
      "aria-label": opts.ariaLabel,
      "aria-current": opts.active ? "page" : undefined,
      "aria-haspopup": opts.hasSubmenu ? "menu" : undefined,
      "data-dock-lit": opts.dockLit ? "true" : undefined,
      "data-submenu-href": opts.dataSubmenuHref,
      "data-scrub-highlight": opts.dataScrubHighlight ? "true" : undefined,
      onClick: opts.onAfterClick ? () => opts.onAfterClick?.() : undefined,
      className: opts.className,
      children: opts.children,
    });
  };

  const layoutIcon =
    layout === "sidebar" ? (
      <PanelLeft className="h-4 w-4" />
    ) : layout === "topbar" ? (
      <PanelTop className="h-4 w-4" />
    ) : (
      <PanelBottom className="h-4 w-4" />
    );

  const layoutCycleButton =
    allowedLayouts.length > 1 ? (
      <button
        type="button"
        onClick={cycleLayout}
        aria-label={`${L.layoutModeLabel}: ${L.layoutNames[layout]}`}
        title={`${L.layoutModeLabel}: ${L.layoutNames[layout]}`}
        className="control-glow focus-ring grid h-9 w-9 place-items-center rounded-lg border border-border/80 bg-muted/45 text-muted-foreground shadow-sm hover:border-primary/40 hover:bg-primary/10 hover:text-primary"
      >
        {layoutIcon}
      </button>
    ) : null;

  const desktopActionBar = (
    <div className="desktop-shell-actions flex items-center gap-1.5 rounded-xl border border-border/80 bg-muted/45 p-1 shadow-sm">
      <button
        type="button"
        onClick={() => setDirectoryOpen(true)}
        aria-label={`${L.directoryTitle} (Ctrl+K)`}
        title={`${L.directoryTitle} (⌘K)`}
        className="control-glow focus-ring hidden h-9 items-center gap-1.5 rounded-lg border border-border/80 bg-background/70 px-2.5 text-xs font-medium text-muted-foreground hover:border-primary/40 hover:text-primary xl:inline-flex"
      >
        <Search className="h-3.5 w-3.5" />
        <kbd className="font-mono text-[10px]">⌘K</kbd>
      </button>
      {layoutCycleButton}
      {actions}
    </div>
  );

  const renderBrandLink = (size: number, showWordmark = true, large = false, compact = false, showSubtitle = true) => {
    const inner = (
      <BrandBlock
        branding={branding}
        size={size}
        showWordmark={showWordmark}
        showSubtitle={showSubtitle}
        large={large}
        compact={compact}
      />
    );
    if (isDeck) return <span className="inline-flex min-w-0 rounded-lg">{inner}</span>;
    return renderLink({ href: "/", className: "focus-ring min-w-0 rounded-lg", children: inner });
  };

  const breadcrumb = (
    <span className="flex min-w-0 items-center text-xs text-muted-foreground">
      <span className="shrink-0">{L.workspace}</span>
      {!isDeck && activeItem && (
        <>
          <span className="px-1.5 text-border">/</span>
          <span className={cn("truncate", showChildCrumb ? "" : "font-medium text-foreground")}>{activeItem.label}</span>
          {showChildCrumb && activeChild && (
            <>
              <span className="px-1.5 text-border">/</span>
              <span className="truncate font-medium text-foreground">{activeChild.label}</span>
            </>
          )}
        </>
      )}
    </span>
  );

  /** Nested children list used by the expanded sidebar and the mobile drawer. */
  const renderChildList = (item: ShellNavItem, onAfterClick?: () => void) => {
    const current = findActiveChild(pathname, item);
    return (
      <div className="relative ml-[1.45rem] mt-1 space-y-0.5 border-l border-border/70 pb-1 pl-3">
        {groupChildren(item.children ?? []).map((group, gi) => (
          <div key={`${group.label ?? "_"}-${gi}`} className="space-y-0.5">
            {group.label && (
              <p className="px-2.5 pb-0.5 pt-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/75">
                {group.label}
              </p>
            )}
            {group.items.map((child) => {
              const active = !isDeck && current?.href === child.href;
              return (
                <React.Fragment key={child.href}>
                  {renderTrigger(child, {
                    active,
                    title: child.description ?? child.label,
                    onAfterClick,
                    className: cn(
                      "focus-ring relative flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[13px] transition-colors",
                      active
                        ? "bg-primary/10 font-medium text-primary"
                        : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                    ),
                    children: (
                      <>
                        <span
                          aria-hidden="true"
                          className={cn(
                            "absolute -left-4 top-1/2 h-[7px] w-[7px] -translate-y-1/2 rounded-full border-2 border-card transition-colors",
                            active ? "bg-primary" : "bg-border"
                          )}
                        />
                        {child.icon && <span className="shrink-0 opacity-80 [&>svg]:h-3.5 [&>svg]:w-3.5">{child.icon}</span>}
                        <span className="truncate">{child.label}</span>
                      </>
                    ),
                  })}
                </React.Fragment>
              );
            })}
          </div>
        ))}
      </div>
    );
  };

  const submenuPanel = submenu ? (
    <NavSubmenu
      panelRef={submenuPanelRef}
      anchor={submenu}
      pathname={pathname}
      hint={submenu.hover || submenu.scrubbing ? undefined : L.submenuHint}
      openLabel={L.submenuOpen}
      highlightedHref={scrubHref}
      onClose={closeSubmenu}
      onPanelHover={(inside) => {
        if (!submenu.hover) return;
        if (inside) clearTimer(hoverCloseTimer);
        else scheduleHoverClose();
      }}
      renderEntry={(target, opts) => renderTrigger(target, { ...opts, active: !isDeck && opts.active })}
    />
  ) : null;

  const mobileHeader = (
    <header className="sticky top-0 z-30 flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-border/80 bg-background/80 px-4 backdrop-blur-xl lg:hidden">
      {renderBrandLink(30, true, false, true)}
      <div className="flex items-center gap-1.5">
        {actions}
        {layout !== "dock" && (
          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-expanded={mobileOpen}
            aria-label={mobileOpen ? L.closeNavigation : L.openNavigation}
            className="control-glow focus-ring grid h-9 w-9 place-items-center rounded-lg border border-border/80 bg-muted/45 text-muted-foreground shadow-sm hover:border-primary/40 hover:text-primary"
          >
            {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        )}
      </div>
    </header>
  );

  const mobileDrawer =
    mobileOpen && layout !== "dock" ? (
      <>
        <button
          type="button"
          aria-label={L.closeNavigation}
          onClick={() => setMobileOpen(false)}
          className="fixed inset-0 top-14 z-30 bg-slate-950/40 backdrop-blur-[1px] lg:hidden"
        />
        <aside className="nya-glass-float animate-nya-pop-in fixed inset-x-3 top-16 z-40 grid max-h-[calc(100vh-5rem)] gap-4 overflow-y-auto rounded-2xl p-4 lg:hidden">
          <nav className="space-y-4">
            {groups.map((group) => (
              <div key={group.id} className="space-y-1">
                <div className="px-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  {group.label}
                </div>
                {group.items.map((item) => {
                  const active = !isDeck && isItemActive(pathname, item);
                  const open = hasChildren(item) && isExpanded(item);
                  return (
                    <div key={item.href}>
                      <div className="relative flex items-center">
                        {renderTrigger(item, {
                          active,
                          onAfterClick: () => setMobileOpen(false),
                          className: cn(
                            "focus-ring flex h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium transition-colors",
                            hasChildren(item) && "pr-11",
                            active ? "bg-primary/12 text-primary" : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                          ),
                          children: (
                            <>
                              {item.icon && <span className="shrink-0">{item.icon}</span>}
                              <span className="truncate">{item.label}</span>
                            </>
                          ),
                        })}
                        {hasChildren(item) && (
                          <button
                            type="button"
                            onClick={() => toggleExpanded(item)}
                            aria-expanded={open}
                            aria-label={L.toggleSubmenu}
                            className="absolute right-1.5 grid h-8 w-8 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            <ChevronDown className={cn("h-4 w-4 transition-transform duration-200", open && "rotate-180")} />
                          </button>
                        )}
                      </div>
                      {open && renderChildList(item, () => setMobileOpen(false))}
                    </div>
                  );
                })}
              </div>
            ))}
          </nav>
          {(mobileDrawerTools || allowedLayouts.length > 1) && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/80 pt-3">
              {mobileDrawerTools}
              {layoutCycleButton}
            </div>
          )}
        </aside>
      </>
    ) : null;

  const directoryColsClass =
    filteredGroups.length <= 1 ? "md:grid-cols-1" : filteredGroups.length === 2 ? "md:grid-cols-2" : "md:grid-cols-3";

  const commandDirectory = directoryOpen ? (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-3 sm:items-center sm:p-6">
      <button
        type="button"
        aria-label={L.closeNavigation}
        onClick={() => setDirectoryOpen(false)}
        className="fixed inset-0 bg-slate-950/50 backdrop-blur-sm"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={L.directoryTitle}
        className="nya-glass-float animate-nya-scale-in relative z-10 flex max-h-[82vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl"
      >
        <div className="flex items-center gap-3 border-b border-border/80 px-5 py-3.5">
          <Search className="h-4 w-4 shrink-0 text-primary" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (!filteredFlat.length) return;
              if (event.key === "ArrowDown" || event.key === "ArrowRight") {
                event.preventDefault();
                setCursor((prev) => (prev + 1) % filteredFlat.length);
              } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
                event.preventDefault();
                setCursor((prev) => (prev - 1 + filteredFlat.length) % filteredFlat.length);
              } else if (event.key === "Enter") {
                const target = filteredFlat[cursor] ?? filteredFlat[0];
                if (!target) return;
                event.preventDefault();
                setDirectoryOpen(false);
                if (isDeck) {
                  if (event.shiftKey) deckRef.current?.openTabInFocusedWindow(target.href);
                  else deckRef.current?.spawnWindow(target.href);
                } else {
                  onNavigate?.(target.href);
                }
              }
            }}
            placeholder={L.directorySearchPlaceholder}
            className="nya-raw-input w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          <button
            type="button"
            aria-label={L.closeNavigation}
            onClick={() => setDirectoryOpen(false)}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="overflow-y-auto p-5">
          {filteredGroups.length === 0 ? (
            <div className="py-10 text-center text-sm text-muted-foreground">{L.directoryEmpty}</div>
          ) : (
            <div className={cn("grid gap-5", directoryColsClass)}>
              {filteredGroups.map((group, idx) => (
                <section key={group.id} className="space-y-2">
                  <div className="flex items-center gap-2 px-1">
                    <span className="font-mono text-[11px] text-primary">0{idx + 1}</span>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{group.label}</h3>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-1">
                    {group.items.map((item) => {
                      const active = !isDeck && matchHref(pathname, item.href, true);
                      const highlighted = filteredFlat.findIndex((c) => c.href === item.href) === cursor;
                      return (
                        <React.Fragment key={item.href}>
                          {renderTrigger(item, {
                            active,
                            onAfterClick: () => setDirectoryOpen(false),
                            className: cn(
                              "focus-ring flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors",
                              active
                                ? "border-primary/35 bg-primary/10 text-primary"
                                : highlighted
                                  ? "border-primary/30 bg-card text-foreground shadow-sm"
                                  : "border-transparent bg-muted/35 text-foreground hover:border-border hover:bg-card"
                            ),
                            children: (
                              <>
                                {item.icon && (
                                  <span
                                    className={cn(
                                      "mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg",
                                      active ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground"
                                    )}
                                  >
                                    {item.icon}
                                  </span>
                                )}
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-xs font-medium sm:text-sm">{item.label}</span>
                                  {item.description && (
                                    <span className="mt-0.5 line-clamp-2 hidden text-[11px] leading-4 text-muted-foreground sm:block">
                                      {item.description}
                                    </span>
                                  )}
                                </span>
                              </>
                            ),
                          })}
                        </React.Fragment>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  ) : null;

  const renderDeckCanvas = (bottomInset: number, enterFrom: "left" | "top" | "bottom") => (
    <main ref={deckHostRef} className="ng-deck-host relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden">
      <DeckWorkspace
        ref={deckRef}
        groups={flatGroups}
        pathname={pathname}
        storageKey={deckStorageKey}
        bottomInset={bottomInset}
        enterFrom={enterFrom}
        labels={deckLabels}
        renderPane={renderPane}
      >
        {children}
      </DeckWorkspace>
    </main>
  );

  const overlays = (
    <>
      <CursorAura />
      {commandDirectory}
      {submenuPanel}
    </>
  );

  let shellBody: React.ReactNode;

  if (layout === "dock") {
    const { primary, isContextual, contextualItems, compactControlCount, dockCols, oddRow2StartIdx, compactMaxWidth } =
      dockModel;
    const isTwoRowDock = isCompactDockViewport || dockOverflow;
    const contextualCompactIdx = primary.length;
    const directoryCompactIdx = compactControlCount - 1;

    const dockIndicator = (item: ShellNavItem, active: boolean) =>
      hasChildren(item) ? (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute left-1/2 top-[3px] flex -translate-x-1/2 gap-[2px]",
            active ? "opacity-80" : "opacity-45 group-hover:opacity-80"
          )}
        >
          <span className="h-[3px] w-[3px] rounded-full bg-current" />
          <span className="h-[3px] w-[3px] rounded-full bg-current" />
          <span className="h-[3px] w-[3px] rounded-full bg-current" />
        </span>
      ) : null;

    const dockTitle = (item: ShellNavItem) =>
      hasChildren(item) && L.dockItemHint ? `${item.label} · ${L.dockItemHint}` : item.label;

    shellBody = (
      <div
        ref={dockShellRef}
        data-nya-enter="bottom"
        data-nya-dock-compact="two-row"
        data-nya-dock-overflow={dockOverflow ? "true" : "false"}
        data-nya-dock-rows={isTwoRowDock ? "2" : "1"}
        className={cn("nya-dock-shell flex flex-col", isDeck ? "h-dvh overflow-hidden" : "min-h-screen")}
      >
        <header
          ref={setDeckHeaderRef}
          className={cn(
            "nya-shell-header relative z-30 flex h-16 w-full shrink-0 items-center justify-between gap-2 border-b px-3 sm:gap-4 sm:px-6",
            isDeck ? "border-border/75 bg-background/75 backdrop-blur-xl" : "border-transparent"
          )}
        >
          <div
            ref={deckHeaderLeftRef}
            className={cn("flex min-w-0 items-center gap-3", hasHeaderToolbar && !isDeck && "flex-1")}
          >
            <div className="shrink-0">{renderBrandLink(34, true, false, true)}</div>
            {!isDeck && (
              <div
                ref={setHeaderToolbarSlot}
                className={cn("min-w-0", hasHeaderToolbar ? "flex flex-1 items-center gap-3" : "hidden")}
              />
            )}
            {!isDeck && !hasHeaderToolbar && activeItem && (
              <button
                type="button"
                onClick={() => setDirectoryOpen(true)}
                className="hidden items-center gap-2 rounded-full px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground md:inline-flex"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                <span className={cn("truncate", !showChildCrumb && "font-medium text-foreground")}>{activeItem.label}</span>
                {showChildCrumb && activeChild && (
                  <>
                    <span className="text-border">/</span>
                    <span className="truncate font-medium text-foreground">{activeChild.label}</span>
                  </>
                )}
              </button>
            )}
          </div>
          <div ref={deckHeaderRightRef} className="shrink-0">
            {desktopActionBar}
          </div>
        </header>

        {isDeck ? (
          renderDeckCanvas(5, "bottom")
        ) : (
          <>
            <main className="nya-dock-main relative z-10 min-h-[calc(100dvh-4rem)] flex-1">
              <div key={`dock:${stageKey}`} className="nya-page-stage ng-page-enter-bottom">
                {children}
              </div>
            </main>
            {footer && (
              <div ref={dockFooterRef} className="nya-dock-footer relative z-10">
                {footer}
              </div>
            )}
          </>
        )}

        <nav
          aria-label={L.workspace}
          data-dock-compact="two-row"
          data-dock-overflow={dockOverflow ? "true" : "false"}
          data-dock-rows={isTwoRowDock ? "2" : "1"}
          style={
            {
              bottom: "calc(var(--ng-dock-bottom, 0.875rem) + env(safe-area-inset-bottom, 0px))",
              "--nya-dock-cols": dockCols,
              "--nya-dock-compact-max-w": compactMaxWidth,
            } as React.CSSProperties
          }
          className="nya-shell-dock fixed left-1/2 z-40 max-w-[calc(100vw-1.25rem)] -translate-x-1/2"
        >
          <div
            ref={dockBarRef}
            className="nya-glass-float nya-shell-dock-bar nya-chrome-from-bottom relative isolate flex max-w-full items-center gap-1 rounded-full px-2 py-1.5"
          >
            {!isDeck && (
              <span
                aria-hidden="true"
                data-animated={dockPill.animated ? "true" : "false"}
                data-visible={dockPill.visible ? "true" : "false"}
                style={{
                  transform: `translate3d(${dockPill.x}px, ${dockPill.y}px, 0)`,
                  width: `${dockPill.width}px`,
                  height: `${dockPill.height}px`,
                  borderRadius: dockPill.radius,
                }}
                className="ng-dock-indicator"
              />
            )}

            {primary.map((item, idx) => {
              const active = !isDeck && isItemActive(pathname, item);
              const lit = !isDeck && item.href === litDockHref;
              const withChildren = hasChildren(item);
              return (
                <span key={item.href} className="contents" {...submenuGestures(item, "above", { hover: true })}>
                  {renderTrigger(item, {
                    active,
                    dockLit: lit,
                    hasSubmenu: withChildren,
                    title: dockTitle(item),
                    ariaLabel: item.label,
                    className: cn(
                      "nya-dock-item group focus-ring relative z-10 inline-flex h-10 shrink-0 select-none items-center justify-center gap-2 overflow-hidden rounded-full text-xs font-medium transition-colors duration-300 [-webkit-touch-callout:none] active:scale-95",
                      withChildren ? "touch-none" : "touch-manipulation",
                      idx === oddRow2StartIdx && "nya-dock-row2-odd-start",
                      submenu?.item.href === item.href && !submenu.hover && "ring-2 ring-primary/45",
                      lit
                        ? cn("px-3.5 text-primary-foreground", !dockPill.visible && "bg-primary shadow-[0_4px_16px_hsl(var(--primary)/0.38)]")
                        : "px-3.5 text-muted-foreground transition-all hover:-translate-y-0.5 hover:bg-muted/80 hover:text-foreground"
                    ),
                    children: (
                      <>
                        {dockIndicator(item, lit)}
                        {item.icon && (
                          <span className="shrink-0 transition-transform duration-200 group-hover:scale-110">{item.icon}</span>
                        )}
                        <span className={cn("nya-dock-label", lit ? "inline" : "hidden md:inline")}>
                          {active && showChildCrumb && activeChild && !isCompactDockViewport ? activeChild.label : item.label}
                        </span>
                      </>
                    ),
                  })}
                </span>
              );
            })}

            {isContextual && activeItem && (
              <>
                <span aria-hidden="true" className="nya-dock-divider relative z-10 mx-1 h-5 w-px shrink-0 bg-border" />
                {contextualItems.map((item) => {
                  const active = isItemActive(pathname, item);
                  const lit = !isDeck && item.href === litDockHref;
                  const withChildren = hasChildren(item);
                  return (
                    <span key={item.href} className="contents" {...submenuGestures(item, "above", { hover: true })}>
                      {renderLink({
                        href: item.href,
                        title: dockTitle(item),
                        "aria-label": item.label,
                        "aria-current": active ? "page" : undefined,
                        "aria-haspopup": withChildren ? "menu" : undefined,
                        "data-dock-lit": lit ? "true" : undefined,
                        className: cn(
                          "nya-dock-item group focus-ring relative z-10 h-10 shrink-0 select-none items-center justify-center gap-1.5 overflow-hidden rounded-full text-xs font-medium transition-colors duration-300 [-webkit-touch-callout:none]",
                          withChildren ? "touch-none" : "touch-manipulation",
                          active
                            ? cn(
                                "nya-dock-contextual-active inline-flex px-3.5",
                                lit
                                  ? cn("text-primary-foreground", !dockPill.visible && "bg-primary shadow-sm")
                                  : "text-muted-foreground",
                                contextualCompactIdx === oddRow2StartIdx && "nya-dock-row2-odd-start"
                              )
                            : "nya-dock-contextual-sibling hidden w-10 text-muted-foreground hover:bg-muted/80 hover:text-foreground sm:inline-flex"
                        ),
                        children: (
                          <>
                            {dockIndicator(item, lit)}
                            {item.icon && <span className="shrink-0">{item.icon}</span>}
                            {active && (
                              <span className="nya-dock-label max-w-28 truncate">
                                {showChildCrumb && activeChild ? activeChild.label : item.label}
                              </span>
                            )}
                          </>
                        ),
                      })}
                    </span>
                  );
                })}
              </>
            )}

            <span aria-hidden="true" className="nya-dock-divider relative z-10 mx-1 h-5 w-px shrink-0 bg-border" />
            <button
              type="button"
              onClick={() => setDirectoryOpen((prev) => !prev)}
              aria-expanded={directoryOpen}
              aria-label={L.openDirectory}
              title={`${L.openDirectory} (⌘K)`}
              className={cn(
                "nya-dock-item focus-ring relative z-10 inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors",
                directoryCompactIdx === oddRow2StartIdx && "nya-dock-row2-odd-start",
                directoryOpen
                  ? "bg-foreground text-background"
                  : "bg-accent text-accent-foreground hover:bg-primary hover:text-primary-foreground"
              )}
            >
              <LayoutGrid className="h-4 w-4 shrink-0" />
              <span className="nya-dock-label hidden sm:inline">{L.openDirectory}</span>
            </button>
          </div>
        </nav>

        {!isDeck && <ScrollToTop label={L.backToTop} dockOffset className="nya-scroll-to-top-dock" />}
        {overlays}
      </div>
    );
  } else if (layout === "topbar") {
    const showTopbarInlineNav = isSmUp;
    const topbarNav = (
      <nav className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {flatItems.map((item) => {
          const active = !isDeck && isItemActive(pathname, item);
          return (
            <span key={item.href} className="contents" {...submenuGestures(item, "below", { hover: true })}>
              {renderTrigger(item, {
                active,
                title: hasChildren(item) && L.dockItemHint ? `${item.label} · ${L.dockItemHint}` : item.label,
                ariaLabel: item.label,
                className: cn(
                  "focus-ring relative inline-flex h-9 shrink-0 select-none items-center gap-1.5 overflow-hidden rounded-lg px-2.5 text-xs font-medium transition-colors duration-150 lg:px-3",
                  active
                    ? "bg-primary/12 text-primary shadow-sm"
                    : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                ),
                hasSubmenu: hasChildren(item),
                children: (
                  <>
                    {item.icon && <span className="shrink-0">{item.icon}</span>}
                    {/* Inactive labels only on very wide screens so every entry stays reachable without scrolling. */}
                    <span className={cn("whitespace-nowrap", !active && "hidden 2xl:inline")}>{item.label}</span>
                    {hasChildren(item) && <ChevronDown className="h-3 w-3 opacity-60" />}
                  </>
                ),
              })}
            </span>
          );
        })}
      </nav>
    );

    const mobileRightControls = (
      <div className="flex items-center gap-1.5">
        {layoutCycleButton}
        {actions}
        <button
          type="button"
          onClick={() => setMobileOpen((prev) => !prev)}
          aria-expanded={mobileOpen}
          aria-label={mobileOpen ? L.closeNavigation : L.openNavigation}
          className="control-glow focus-ring grid h-9 w-9 place-items-center rounded-lg border border-border/80 bg-muted/45 text-muted-foreground shadow-sm hover:border-primary/40 hover:text-primary"
        >
          {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
        </button>
      </div>
    );

    shellBody = (
      <div data-nya-enter="top" className={cn("flex flex-col", isDeck ? "h-dvh overflow-hidden" : "min-h-screen")}>
        <header
          className={cn(
            "nya-shell-header sticky top-0 z-40 w-full shrink-0 border-b border-border/80 bg-background/80 backdrop-blur-xl",
            isDesktopLg ? "px-6" : "px-3 sm:px-4"
          )}
        >
          {isTopbarStacked ? (
            <div className={cn("flex min-h-14 w-full items-center py-2", isDesktopLg ? "gap-4" : "gap-2.5 sm:gap-3")}>
              <div className="shrink-0">{renderBrandLink(isDesktopLg ? 34 : 30, isDesktopLg, false, false)}</div>
              {showTopbarInlineNav && <span aria-hidden="true" className="h-6 w-px shrink-0 bg-border" />}
              <div className="flex min-w-0 flex-1 flex-col justify-center gap-1">
                <div className="flex min-w-0 items-center justify-between gap-2">
                  {showTopbarInlineNav ? topbarNav : <span aria-hidden="true" className="min-w-0 flex-1" />}
                  <div className="shrink-0">{showTopbarInlineNav ? desktopActionBar : mobileRightControls}</div>
                </div>
                {!isDeck && (
                  <div
                    ref={setHeaderDescriptionSlot}
                    className="min-w-0 text-left empty:hidden"
                  />
                )}
              </div>
            </div>
          ) : (
            <div className="flex h-16 w-full items-center justify-between gap-4">
              <div className="nya-chrome-from-top flex min-w-0 flex-1 items-center gap-4">
                {renderBrandLink(34, true, false, false)}
                <span aria-hidden="true" className="h-5 w-px shrink-0 bg-border" />
                {topbarNav}
              </div>
              <div className="flex min-w-0 shrink-0 items-center gap-3">
                {!isDeck && (
                  <div
                    ref={setHeaderDescriptionSlot}
                    className="flex min-w-0 items-center empty:hidden"
                  />
                )}
                <div className="shrink-0">{desktopActionBar}</div>
              </div>
            </div>
          )}
        </header>
        {!showTopbarInlineNav && mobileDrawer}

        {isDeck ? (
          renderDeckCanvas(5, "top")
        ) : (
          <>
            <main className="relative z-10 min-h-[calc(100dvh-3.5rem)] flex-1 lg:min-h-[calc(100dvh-4rem)]">
              <div key={`topbar:${stageKey}`} className="nya-page-stage ng-page-enter-top">
                {children}
              </div>
            </main>
            {footer}
          </>
        )}
        {!isDeck && <ScrollToTop label={L.backToTop} />}
        {overlays}
      </div>
    );
  } else {
    const CollapseIcon = collapsed ? PanelLeftOpen : PanelLeftClose;
    shellBody = (
      <div data-nya-enter="left" className={cn(isDeck ? "h-dvh overflow-hidden" : "min-h-screen")}>
        <aside
          aria-label={L.workspace}
          className={cn(
            "nya-side-shell nya-chrome-from-left fixed inset-y-0 left-0 z-40 hidden flex-col border-r border-border/80 bg-card/80 backdrop-blur-xl transition-[width] duration-300 ease-[cubic-bezier(.16,1,.3,1)] lg:flex",
            collapsed ? "w-[4.75rem]" : "w-64"
          )}
        >
          <div className={cn("border-b border-border/80 px-5 py-5", collapsed && "flex justify-center px-2")}>
            {renderBrandLink(40, !collapsed, true)}
          </div>

          <nav
            ref={sideNavRef}
            className={cn("nya-side-scroll flex-1 space-y-6 overflow-y-auto py-5", collapsed ? "px-2.5" : "px-3")}
          >
            {groups.map((group) => (
              <div key={group.id} className="space-y-1">
                {collapsed ? (
                  <div aria-hidden="true" className="mx-auto mb-2 h-px w-6 bg-border/80" />
                ) : (
                  <div className="flex items-center gap-2 px-3 pb-1">
                    <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/85">
                      {group.label}
                    </span>
                    <span aria-hidden="true" className="h-px flex-1 bg-gradient-to-r from-border/80 to-transparent" />
                  </div>
                )}
                {group.items.map((item) => {
                  const active = !isDeck && isItemActive(pathname, item);
                  const lit = active;
                  const withChildren = hasChildren(item);
                  const open = withChildren && !collapsed && isExpanded(item);
                  return (
                    <div key={item.href}>
                      <div
                        className="contents"
                        {...(collapsed ? submenuGestures(item, "right", { hover: true }) : {})}
                      >
                        <div className="relative flex items-center">
                          {renderTrigger(item, {
                            active,
                            title: collapsed ? item.label : item.description ?? item.label,
                            ariaLabel: item.label,
                            className: cn(
                              "group focus-ring relative flex h-11 w-full items-center gap-3 rounded-xl px-2.5 text-left text-sm font-medium transition-all duration-150 active:scale-[0.985]",
                              collapsed && "justify-center px-0",
                              withChildren && !collapsed && "pr-10",
                              lit
                                ? "bg-primary/12 text-primary shadow-sm"
                                : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                            ),
                            children: (
                              <>
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    "absolute -left-3 top-2.5 bottom-2.5 w-[3px] rounded-r-full bg-primary transition-opacity",
                                    lit ? "opacity-100" : "opacity-0",
                                    collapsed && "-left-2.5"
                                  )}
                                />
                                {item.icon && (
                                  <span
                                    className={cn(
                                      "relative grid h-8 w-8 shrink-0 place-items-center rounded-lg transition-all duration-200",
                                      lit
                                        ? "bg-primary text-primary-foreground shadow-[0_6px_16px_-6px_hsl(var(--primary)/0.65)]"
                                        : "bg-muted/55 text-muted-foreground group-hover:scale-105 group-hover:bg-muted group-hover:text-foreground"
                                    )}
                                  >
                                    {item.icon}
                                    {collapsed && withChildren && (
                                      <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border-2 border-card bg-primary/70" />
                                    )}
                                  </span>
                                )}
                                <span className={collapsed ? "sr-only" : "truncate"}>{item.label}</span>
                              </>
                            ),
                          })}
                          {withChildren && !collapsed && (
                            <button
                              type="button"
                              onClick={() => toggleExpanded(item)}
                              aria-expanded={open}
                              aria-label={L.toggleSubmenu}
                              className={cn(
                                "absolute right-1.5 grid h-7 w-7 place-items-center rounded-lg transition-colors",
                                active
                                  ? "text-primary hover:bg-primary/15"
                                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
                              )}
                            >
                              <ChevronDown className={cn("h-4 w-4 transition-transform duration-300", open && "rotate-180")} />
                            </button>
                          )}
                        </div>
                      </div>
                      {withChildren && !collapsed && (
                        <div
                          className="grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(.16,1,.3,1)]"
                          style={{ gridTemplateRows: open ? "1fr" : "0fr", opacity: open ? 1 : 0 }}
                        >
                          <div className="min-h-0 overflow-hidden">{renderChildList(item)}</div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </nav>

          <div className={cn("border-t border-border/80 p-3", collapsed && "px-2.5")}>
            <button
              type="button"
              onClick={toggleCollapsed}
              aria-pressed={collapsed}
              aria-label={collapsed ? L.expandSidebar : L.collapseSidebar}
              title={collapsed ? L.expandSidebar : L.collapseSidebar}
              className={cn(
                "control-glow focus-ring flex h-10 w-full items-center gap-3 rounded-xl border border-border/80 bg-muted/35 px-3 text-sm font-medium text-muted-foreground shadow-sm transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary",
                collapsed && "justify-center px-0"
              )}
            >
              <CollapseIcon className={cn("shrink-0", collapsed ? "h-5 w-5" : "h-4 w-4")} />
              <span className={collapsed ? "sr-only" : "truncate"}>{collapsed ? L.expandSidebar : L.collapseSidebar}</span>
            </button>
          </div>
        </aside>

        {mobileHeader}
        {mobileDrawer}

        <div
          className={cn(
            "flex flex-col transition-[padding] duration-300 ease-[cubic-bezier(.16,1,.3,1)]",
            isDeck ? "h-dvh overflow-hidden" : "min-h-screen",
            collapsed ? "lg:pl-[4.75rem]" : "lg:pl-64"
          )}
        >
          <div
            ref={setDeckHeaderRef}
            className={cn(
              "nya-shell-header desktop-page-tools relative z-30 hidden h-16 w-full shrink-0 items-center justify-between gap-4 border-b border-border/80 px-6 lg:flex",
              isDeck && "bg-background/75 backdrop-blur-xl"
            )}
          >
            {isDeck ? (
              <span aria-hidden="true" />
            ) : (
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <div
                  ref={setHeaderToolbarSlot}
                  className={cn("min-w-0", hasHeaderToolbar ? "flex flex-1 items-center gap-3" : "hidden")}
                />
                {!hasHeaderToolbar && breadcrumb}
              </div>
            )}
            <div ref={deckHeaderRightRef} className="shrink-0">
              {desktopActionBar}
            </div>
          </div>
          {isDeck ? (
            renderDeckCanvas(5, "left")
          ) : (
            <>
              <main className="relative z-10 min-h-[calc(100dvh-3.5rem)] flex-1 lg:min-h-[calc(100dvh-4rem)]">
                <div key={`sidebar:${stageKey}`} className="nya-page-stage ng-page-enter-left">
                  {children}
                </div>
              </main>
              {footer}
            </>
          )}
        </div>
        {!isDeck && <ScrollToTop label={L.backToTop} />}
        {overlays}
      </div>
    );
  }

  return <ShellContext.Provider value={contextValue}>{shellBody}</ShellContext.Provider>;
}
