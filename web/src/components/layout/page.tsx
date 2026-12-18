import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useIsEmbeddedPane } from "@/components/layout/embedded-pane-context";
import { useNyaShell } from "@/components/layout/shell/app-shell";
import { cn } from "@/lib/utils";

const WIDTHS = {
  full: "max-w-none",
  wide: "max-w-6xl",
  default: "max-w-5xl",
  medium: "max-w-4xl",
  narrow: "max-w-3xl",
} as const;

export type PageWidth = keyof typeof WIDTHS;

/** Centered page container with comfortable reading widths (masonry pages use `full`). */
export function Page({
  width = "default",
  className,
  children,
}: {
  width?: PageWidth;
  className?: string;
  children: ReactNode;
}) {
  const isEmbedded = useIsEmbeddedPane();
  const shell = useNyaShell();
  const headingInHeader = Boolean(!isEmbedded && shell?.hasHeaderToolbar);

  return (
    <div
      className={cn(
        "mx-auto w-full px-4 pb-10 sm:px-6",
        headingInHeader ? "pt-2 sm:pt-3" : "pt-6",
        WIDTHS[width],
        className
      )}
    >
      <div className="space-y-5">{children}</div>
    </div>
  );
}

/**
 * Compact page heading: icon tile + title (+ count + description).
 * - In Dock / Sidebar classic shell modes, relocates right of the shell logo.
 * - In Topbar desktop mode, removes the redundant in-page title block and places
 *   the descriptive text immediately left of the top-right controls.
 * - Any page `actions` stay inline at the top of the page.
 */
export function PageHeading({
  title,
  icon,
  count,
  description,
  actions,
  inline = false,
  className,
}: {
  title: ReactNode;
  icon?: ReactNode;
  count?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  inline?: boolean;
  className?: string;
}) {
  const isEmbedded = useIsEmbeddedPane();
  const shell = useNyaShell();
  const setHasHeaderToolbar = shell?.setHasHeaderToolbar;

  const [isDesktopLg, setIsDesktopLg] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.matchMedia("(min-width: 1024px)").matches : true
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const sync = () => setIsDesktopLg(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const canPortalToHeader = Boolean(
    !inline &&
      !isEmbedded &&
      shell &&
      shell.workspaceMode !== "deck" &&
      shell.layout !== "topbar" &&
      (shell.layout === "dock" || isDesktopLg) &&
      shell.headerToolbarSlot
  );

  const isTopbarMode = Boolean(
    !inline &&
      !isEmbedded &&
      shell &&
      shell.workspaceMode !== "deck" &&
      shell.layout === "topbar"
  );

  const liftedFromBody = canPortalToHeader || isTopbarMode;

  useEffect(() => {
    if (!setHasHeaderToolbar || isEmbedded || inline) return;
    setHasHeaderToolbar(liftedFromBody);
    return () => setHasHeaderToolbar(false);
  }, [setHasHeaderToolbar, isEmbedded, inline, liftedFromBody]);

  if (canPortalToHeader && shell?.headerToolbarSlot) {
    const headerNode = (
      <div className="flex min-w-0 items-center gap-2.5">
        {shell.layout === "dock" && (
          <span aria-hidden="true" className="h-5 w-px shrink-0 bg-border/80" />
        )}
        {icon && (
          <div className="ng-icon-tile hidden h-8 w-8 shrink-0 rounded-lg sm:grid [&>svg]:h-4 [&>svg]:w-4">
            {icon}
          </div>
        )}
        <div className="min-w-0">
          <div className="flex min-w-0 items-baseline gap-2">
            <h1 className="ng-title truncate !text-base sm:!text-lg">{title}</h1>
            {count !== undefined && count !== null && (
              <span className="ng-count-pill shrink-0">{count}</span>
            )}
          </div>
          {description && (
            <p className="hidden max-w-[34rem] truncate text-[11px] leading-tight text-muted-foreground lg:block">
              {description}
            </p>
          )}
        </div>
      </div>
    );

    return (
      <>
        {createPortal(headerNode, shell.headerToolbarSlot) as unknown as ReactElement}
        {actions && (
          <div className={cn("flex flex-wrap items-center justify-end gap-2", className)}>
            {actions}
          </div>
        )}
      </>
    );
  }

  if (isTopbarMode) {
    const stacked = Boolean(shell?.isTopbarStacked);
    const descNode =
      description && shell?.headerDescriptionSlot ? (
        <p
          title={typeof description === "string" ? description : undefined}
          className={
            stacked
              ? "w-full text-left text-xs leading-snug text-muted-foreground line-clamp-2"
              : "max-w-[11rem] truncate text-right text-xs text-muted-foreground xl:max-w-[19rem] 2xl:max-w-[26rem]"
          }
        >
          {description}
        </p>
      ) : null;

    return (
      <>
        {descNode && shell?.headerDescriptionSlot
          ? (createPortal(descNode, shell.headerDescriptionSlot) as unknown as ReactElement)
          : null}
        {actions && (
          <div className={cn("flex flex-wrap items-center justify-end gap-2", className)}>
            {actions}
          </div>
        )}
      </>
    );
  }

  return (
    <header className={cn("flex flex-wrap items-end justify-between gap-x-4 gap-y-3", className)}>
      <div className="flex min-w-0 items-center gap-3">
        {icon && <div className="ng-icon-tile">{icon}</div>}
        <div className="min-w-0">
          <div className="flex items-baseline gap-2.5">
            <h1 className="ng-title truncate">{title}</h1>
            {count !== undefined && count !== null && <span className="ng-count-pill">{count}</span>}
          </div>
          {description && <p className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** Section card used by settings-like pages: title row + body. */
export function Section({
  title,
  description,
  icon,
  actions,
  className,
  bodyClassName,
  children,
}: {
  title?: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn("ng-surface", className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 px-5 py-4">
          <div className="flex min-w-0 items-start gap-2.5">
            {icon && <span className="mt-0.5 text-primary">{icon}</span>}
            <div className="min-w-0">
              {title && <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>}
              {description && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>}
            </div>
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={cn("p-5", bodyClassName)}>{children}</div>
    </section>
  );
}

/** Friendly empty / error placeholder with an icon bubble. */
export function EmptyHint({
  icon,
  title,
  description,
  action,
  tone = "default",
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  tone?: "default" | "error";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed px-6 py-14 text-center",
        tone === "error" ? "border-destructive/35 bg-destructive/[0.04]" : "border-border/80 bg-card/40",
        className
      )}
    >
      {icon && (
        <div
          className={cn(
            "grid h-12 w-12 place-items-center rounded-2xl",
            tone === "error" ? "bg-destructive/10 text-destructive" : "bg-primary/10 text-primary"
          )}
        >
          {icon}
        </div>
      )}
      <div className="space-y-1">
        <p className={cn("text-sm font-semibold", tone === "error" && "text-destructive")}>{title}</p>
        {description && <p className="mx-auto max-w-sm text-xs leading-relaxed text-muted-foreground">{description}</p>}
      </div>
      {action && <div className="pt-1">{action}</div>}
    </div>
  );
}

/** Label/value row for definition-style metadata lists. */
export function MetaRow({
  label,
  children,
  mono,
}: {
  label: ReactNode;
  children: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5 text-xs">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className={cn("min-w-0 truncate text-right font-medium", mono && "font-mono text-[11px] font-normal")}>
        {children}
      </span>
    </div>
  );
}
