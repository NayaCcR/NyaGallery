"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SelectMenuOption<T extends string> {
  value: T;
  label: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  keywords?: string;
  disabled?: boolean;
}

export interface SelectMenuProps<T extends string> {
  value: T;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<SelectMenuOption<T>>;
  ariaLabel: string;
  prefix?: React.ReactNode;
  placeholder?: React.ReactNode;
  align?: "start" | "end";
  fullWidth?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyText?: React.ReactNode;
  size?: "sm" | "md";
  disabled?: boolean;
  className?: string;
  triggerClassName?: string;
  menuClassName?: string;
}

function optionText<T extends string>(option: SelectMenuOption<T>): string {
  const parts: string[] = [option.value];
  if (typeof option.label === "string" || typeof option.label === "number") {
    parts.push(String(option.label));
  }
  if (typeof option.description === "string" || typeof option.description === "number") {
    parts.push(String(option.description));
  }
  if (option.keywords) parts.push(option.keywords);
  return parts.join(" ").toLowerCase();
}

export function SelectMenu<T extends string>({
  value,
  onValueChange,
  options,
  ariaLabel,
  prefix,
  placeholder,
  align = "start",
  fullWidth = false,
  searchable,
  searchPlaceholder = "Filter...",
  emptyText = "—",
  size = "md",
  disabled = false,
  className,
  triggerClassName,
  menuClassName,
}: SelectMenuProps<T>) {
  const [open, setOpen] = useState(false);
  const [openUp, setOpenUp] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const current = options.find((option) => option.value === value);
  const showSearch = searchable ?? options.length > 6;

  const filteredOptions = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return options;
    return options.filter((option) => optionText(option).includes(trimmed));
  }, [options, query]);

  useLayoutEffect(() => {
    if (!open || !rootRef.current || typeof window === "undefined") return;
    const rect = rootRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    setOpenUp(spaceBelow < 240 && spaceAbove > spaceBelow);
  }, [open]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    if (showSearch) {
      window.requestAnimationFrame(() => searchInputRef.current?.focus());
    }
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, showSearch]);

  return (
    <div ref={rootRef} className={cn("relative", fullWidth ? "block w-full" : "inline-block", className)}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        className={cn(
          "nya-input-alive focus-ring inline-flex items-center justify-between gap-2 rounded-lg border border-input bg-card/85 px-3 text-foreground shadow-sm transition-all hover:border-primary/45 hover:bg-accent/55 disabled:pointer-events-none disabled:opacity-50",
          size === "sm" ? "h-8 text-xs" : "h-9 text-sm",
          fullWidth ? "w-full" : "max-w-[20rem]",
          open && "border-primary/55 shadow-[0_0_20px_-4px_hsl(var(--primary)/0.35)]",
          triggerClassName
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          {prefix && <span className="shrink-0 text-xs text-muted-foreground">{prefix}</span>}
          {current?.icon && <span className="shrink-0 text-primary">{current.icon}</span>}
          <span className={cn("truncate", !current && "text-muted-foreground")}>
            {current?.label ?? placeholder ?? value}
          </span>
        </span>
        <ChevronDown
          className={cn(
            "ml-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-300 ease-[cubic-bezier(.34,1.56,.64,1)]",
            open && "rotate-180 text-primary"
          )}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className={cn(
            "nya-glass-float animate-pop-in absolute z-50 w-max min-w-[11.5rem] max-w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-xl p-1.5 text-popover-foreground",
            fullWidth && "w-full",
            openUp ? "bottom-[calc(100%+0.4rem)]" : "top-[calc(100%+0.4rem)]",
            align === "end"
              ? openUp
                ? "right-0 origin-bottom-right"
                : "right-0 origin-top-right"
              : openUp
                ? "left-0 origin-bottom-left"
                : "left-0 origin-top-left",
            menuClassName
          )}
        >
          {showSearch && (
            <div className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-border/75 bg-background/75 px-2 py-1">
              <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={searchPlaceholder}
                className="nya-raw-input w-full min-w-0 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="Clear filter"
                  className="text-muted-foreground transition-colors hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          )}

          <div className="max-h-52 space-y-0.5 overflow-y-auto pr-0.5">
            {filteredOptions.length === 0 ? (
              <div className="px-2.5 py-3 text-center text-xs text-muted-foreground">{emptyText}</div>
            ) : (
              filteredOptions.map((option) => {
                const active = option.value === value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="option"
                    aria-selected={active}
                    disabled={option.disabled}
                    onClick={() => {
                      onValueChange(option.value);
                      setOpen(false);
                    }}
                    className={cn(
                      "focus-ring flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors disabled:pointer-events-none disabled:opacity-45",
                      active
                        ? "bg-primary/10 font-medium text-primary"
                        : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {option.icon && <span className="shrink-0">{option.icon}</span>}
                      <span className="min-w-0">
                        <span className="block truncate">{option.label}</span>
                        {option.description && (
                          <span className="block truncate text-[11px] font-normal text-muted-foreground">
                            {option.description}
                          </span>
                        )}
                      </span>
                    </span>
                    {active && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
