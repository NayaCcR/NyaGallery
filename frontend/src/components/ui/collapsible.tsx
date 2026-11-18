"use client";

import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

export interface CollapsibleProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  badge?: React.ReactNode;
  icon?: React.ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  contentClassName?: string;
  children: React.ReactNode;
}

export function Collapsible({
  title,
  subtitle,
  badge,
  icon,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  className,
  contentClassName,
  children,
}: CollapsibleProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const contentId = useId();
  const isOpen = controlledOpen ?? uncontrolledOpen;

  const toggle = () => {
    const next = !isOpen;
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };

  return (
    <section
      data-open={isOpen ? "true" : "false"}
      className={cn(
        "overflow-hidden rounded-xl border border-border/80 bg-card/85 transition-colors",
        isOpen && "border-border",
        className
      )}
    >
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={contentId}
        onClick={toggle}
        className="focus-ring flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/45"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          {icon && <span className="shrink-0 text-muted-foreground">{icon}</span>}
          <span className="min-w-0">
            <span className="flex items-center gap-2 text-sm font-medium leading-5">
              <span className="truncate">{title}</span>
              {badge}
            </span>
            {subtitle && (
              <span className="mt-0.5 block truncate text-xs font-normal text-muted-foreground">
                {subtitle}
              </span>
            )}
          </span>
        </span>
        <ChevronDown
          className={cn(
            "h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-300 ease-[cubic-bezier(.22,1,.36,1)]",
            isOpen && "rotate-180"
          )}
        />
      </button>
      <div id={contentId} data-open={isOpen ? "true" : "false"} className="nya-collapse">
        <div className="nya-collapse-inner">
          <div className={cn("border-t border-border/70 px-3.5 py-3", contentClassName)}>
            {children}
          </div>
        </div>
      </div>
    </section>
  );
}
