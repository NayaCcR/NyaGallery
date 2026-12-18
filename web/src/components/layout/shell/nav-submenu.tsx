import { useLayoutEffect, useRef, useState, useEffect, type CSSProperties, type ReactNode, type RefObject } from "react";
import { ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  findActiveChild,
  groupChildren,
  matchHref,
  type ShellNavChild,
  type ShellNavItem,
} from "@/components/layout/shell/nav-model";

export type SubmenuPlacement = "above" | "below" | "right";

export interface SubmenuAnchor {
  item: ShellNavItem;
  rect: DOMRect;
  placement: SubmenuPlacement;
  /** Opened by hovering (dock / collapsed sidebar / topbar): closes automatically when the pointer leaves. */
  hover: boolean;
  /** Opened by touch/pointer long-press and currently tracking a drag-to-select gesture. */
  scrubbing?: boolean;
}

export type SubmenuEntryRenderer = (
  target: ShellNavItem | ShellNavChild,
  opts: {
    active: boolean;
    className: string;
    title?: string;
    dataSubmenuHref?: string;
    dataScrubHighlight?: boolean;
    onAfterClick: () => void;
    children: ReactNode;
  }
) => ReactNode;

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), Math.max(min, max));

/** Floating second-level menu shared by the dock (hover / long-press slide / right-click), collapsed sidebar and topbar flyouts. */
export function NavSubmenu({
  anchor,
  pathname,
  hint,
  openLabel,
  highlightedHref = null,
  panelRef: externalPanelRef,
  renderEntry,
  onClose,
  onPanelHover,
}: {
  anchor: SubmenuAnchor;
  pathname: string;
  hint?: string;
  openLabel: string;
  highlightedHref?: string | null;
  panelRef?: RefObject<HTMLDivElement>;
  renderEntry: SubmenuEntryRenderer;
  onClose: () => void;
  onPanelHover?: (inside: boolean) => void;
}) {
  const internalRef = useRef<HTMLDivElement>(null);
  const panelRef = externalPanelRef ?? internalRef;
  const [style, setStyle] = useState<CSSProperties>({ left: 0, top: 0, visibility: "hidden" });
  const [origin, setOrigin] = useState("bottom center");
  const { item, rect, placement, scrubbing } = anchor;
  const children = item.children ?? [];
  const activeChild = findActiveChild(pathname, item);

  useLayoutEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    // offset* ignores the pop-in scale transform, so the measured size is the final layout size.
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 8;
    const gap = placement === "right" ? 6 : 10;
    let left: number;
    let top: number;
    let nextOrigin = "bottom center";
    if (placement === "right") {
      left = rect.right + gap;
      top = rect.top - 6;
      nextOrigin = "left top";
    } else {
      left = rect.left + rect.width / 2 - width / 2;
      if (placement === "above") {
        top = rect.top - gap - height;
        if (top < margin) {
          top = rect.bottom + gap;
          nextOrigin = "top center";
        }
      } else {
        top = rect.bottom + gap;
        nextOrigin = "top center";
        if (top + height > vh - margin) {
          top = rect.top - gap - height;
          nextOrigin = "bottom center";
        }
      }
    }
    setOrigin(nextOrigin);
    setStyle({
      left: clamp(left, margin, vw - width - margin),
      top: clamp(top, margin, vh - height - margin),
      visibility: "visible",
    });
  }, [panelRef, rect, placement]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (scrubbing) return;
      if (panelRef.current && panelRef.current.contains(event.target as Node)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const onResize = () => onClose();
    // Defer so the gesture that opened the menu does not immediately close it.
    const timer = window.setTimeout(() => document.addEventListener("pointerdown", onPointerDown), 0);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [onClose, panelRef, scrubbing]);

  const parentActive = matchHref(pathname, item.href, true);
  const parentScrubbed = Boolean(scrubbing && highlightedHref === item.href);
  const grouped = groupChildren(children);
  // Many children: drop descriptions (kept as tooltips) and, above/below the anchor, lay them out in two columns.
  const dense = children.length > 6;
  const twoCol = dense && placement !== "right";

  return (
    <div
      ref={panelRef}
      role="menu"
      aria-label={item.label}
      data-scrubbing={scrubbing ? "true" : undefined}
      style={{ ...style, transformOrigin: origin }}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") onPanelHover?.(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") onPanelHover?.(false);
      }}
      className={cn(
        "nya-glass-float animate-nya-pop-in fixed z-[60] max-w-[calc(100vw-1rem)] overflow-hidden rounded-2xl",
        scrubbing && "select-none touch-none [-webkit-touch-callout:none]",
        twoCol ? "w-[26rem]" : "w-72"
      )}
    >
      <div className="flex items-center gap-3 border-b border-border/70 px-3.5 py-3">
        {item.icon && (
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground shadow-[0_6px_18px_-6px_hsl(var(--primary)/0.6)]">
            {item.icon}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-foreground">{item.label}</p>
          {item.description && <p className="truncate text-[11px] text-muted-foreground">{item.description}</p>}
        </div>
        {renderEntry(item, {
          active: parentActive,
          dataSubmenuHref: item.href,
          dataScrubHighlight: parentScrubbed,
          onAfterClick: onClose,
          className: cn(
            "inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-[transform,background-color,color,border-color,box-shadow] duration-150 ease-[cubic-bezier(.22,1,.36,1)]",
            parentScrubbed
              ? "scale-[1.06] border-primary bg-primary text-primary-foreground shadow-[0_6px_16px_-6px_hsl(var(--primary)/0.7)]"
              : parentActive
                ? "border-primary/40 bg-primary/10 text-primary"
                : "border-border/80 bg-background/70 text-muted-foreground hover:border-primary/40 hover:text-primary"
          ),
          children: (
            <>
              {openLabel}
              <ArrowUpRight className="h-3 w-3" />
            </>
          ),
        })}
      </div>

      <div className="max-h-[min(62vh,28rem)] space-y-1 overflow-y-auto p-1.5">
        {grouped.map((group, gi) => (
          <div key={`${group.label ?? "_"}-${gi}`}>
            {group.label && (
              <p className="px-2.5 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/80">
                {group.label}
              </p>
            )}
            <div className={cn(twoCol ? "grid grid-cols-2 gap-0.5" : "space-y-0.5")}>
              {group.items.map((child) => {
                const active = activeChild?.href === child.href;
                const scrubbed = Boolean(scrubbing && highlightedHref === child.href);
                return (
                  <div key={child.href} role="none" className="min-w-0">
                    {renderEntry(child, {
                      active,
                      title: child.description ?? child.label,
                      dataSubmenuHref: child.href,
                      dataScrubHighlight: scrubbed,
                      onAfterClick: onClose,
                      className: cn(
                        "group flex w-full items-center gap-2.5 rounded-xl px-2.5 text-left transition-[transform,background-color,color,box-shadow] duration-150 ease-[cubic-bezier(.22,1,.36,1)]",
                        dense ? "py-1.5" : "py-2",
                        scrubbed
                          ? "relative z-10 scale-[1.03] bg-primary text-primary-foreground shadow-[0_8px_20px_-8px_hsl(var(--primary)/0.75)]"
                          : active
                            ? "bg-primary/12 text-primary"
                            : "text-foreground hover:bg-muted/70"
                      ),
                      children: (
                        <>
                          {child.icon && (
                            <span
                              className={cn(
                                "grid shrink-0 place-items-center rounded-lg transition-colors duration-150",
                                dense ? "h-7 w-7 [&>svg]:h-3.5 [&>svg]:w-3.5" : "h-7 w-7",
                                scrubbed
                                  ? "bg-primary-foreground/20 text-primary-foreground"
                                  : active
                                    ? "bg-primary text-primary-foreground"
                                    : "bg-muted/70 text-muted-foreground group-hover:text-foreground"
                              )}
                            >
                              {child.icon}
                            </span>
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-medium">{child.label}</span>
                            {!dense && child.description && (
                              <span
                                className={cn(
                                  "block truncate text-[11px]",
                                  scrubbed ? "text-primary-foreground/85" : "text-muted-foreground"
                                )}
                              >
                                {child.description}
                              </span>
                            )}
                          </span>
                        </>
                      ),
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {hint && (
        <p className="border-t border-border/60 px-3.5 py-2 text-[10.5px] leading-4 text-muted-foreground/85">{hint}</p>
      )}
    </div>
  );
}
