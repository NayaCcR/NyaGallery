import { Layers } from "lucide-react";
import { cn } from "@/lib/utils";
import { useNyaShell } from "@/components/layout/shell/app-shell";

export interface WorkspaceModeCardLabels {
  title?: string;
  classicStatus?: string;
  deckStatus?: string;
  classicBadge?: string;
  deckBadge?: string;
}

/** Classic single page / Deck multi-window toggle bound to the local shell context. */
export function WorkspaceModeCard({
  labels,
  onAfterToggle,
  className,
}: {
  labels?: WorkspaceModeCardLabels;
  onAfterToggle?: () => void;
  className?: string;
}) {
  const shell = useNyaShell();
  if (!shell) return null;
  const isDeck = shell.workspaceMode === "deck";

  return (
    <button
      type="button"
      role="switch"
      aria-checked={isDeck}
      onClick={() => {
        shell.toggleWorkspaceMode();
        onAfterToggle?.();
      }}
      className={cn(
        "focus-ring group flex w-full items-center justify-between gap-2.5 rounded-xl border p-2.5 text-left transition-all duration-200 active:scale-[0.985]",
        isDeck
          ? "border-primary/55 bg-primary/10 shadow-[0_0_22px_-6px_hsl(var(--primary)/0.4)]"
          : "border-border bg-muted/45 hover:border-primary/45 hover:bg-primary/[0.06]",
        className
      )}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <span
          aria-hidden="true"
          className={cn(
            "grid h-8 w-8 shrink-0 place-items-center rounded-lg border transition-colors",
            isDeck
              ? "border-primary/40 bg-primary text-primary-foreground shadow-sm"
              : "border-border/80 bg-card text-primary group-hover:border-primary/35"
          )}
        >
          <Layers className="h-4 w-4" />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-xs font-semibold text-foreground">{labels?.title ?? "Deck Mode"}</span>
          <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
            {isDeck ? (labels?.deckStatus ?? "Multi-window desktop") : (labels?.classicStatus ?? "Classic single page")}
          </span>
        </span>
      </span>
      <span
        aria-hidden="true"
        className={cn(
          "shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold tracking-wide transition-colors",
          isDeck ? "border-primary/40 bg-primary text-primary-foreground" : "border-border/80 bg-background/80 text-muted-foreground"
        )}
      >
        {isDeck ? (labels?.deckBadge ?? "DECK") : (labels?.classicBadge ?? "CLASSIC")}
      </span>
    </button>
  );
}
