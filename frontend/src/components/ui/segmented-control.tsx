"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export interface SegmentedOption<T extends string> {
  value: T;
  label: React.ReactNode;
  icon?: React.ReactNode;
  badge?: React.ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  value: T;
  onValueChange: (value: T, event?: React.MouseEvent<HTMLButtonElement>) => void;
  options: ReadonlyArray<SegmentedOption<T>>;
  ariaLabel?: string;
  size?: "sm" | "md";
  fullWidth?: boolean;
  className?: string;
}

export function SegmentedControl<T extends string>({
  value,
  onValueChange,
  options,
  ariaLabel,
  size = "md",
  fullWidth = false,
  className,
}: SegmentedControlProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [indicator, setIndicator] = useState<{ left: number; width: number } | null>(null);

  const activeIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value)
  );

  const measure = useCallback(() => {
    const container = containerRef.current;
    const activeButton = itemRefs.current[activeIndex];
    if (!container || !activeButton) return;
    setIndicator({
      left: activeButton.offsetLeft,
      width: activeButton.offsetWidth,
    });
  }, [activeIndex]);

  useLayoutEffect(() => {
    measure();
  }, [measure, options.length]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [measure]);

  const moveFocus = (nextIndex: number) => {
    const total = options.length;
    for (let step = 0; step < total; step += 1) {
      const idx = (nextIndex + step + total) % total;
      const option = options[idx];
      if (option && !option.disabled) {
        onValueChange(option.value);
        itemRefs.current[idx]?.focus();
        return;
      }
    }
  };

  return (
    <div
      ref={containerRef}
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn(
        "relative inline-flex items-center rounded-lg border border-border/80 bg-muted/50 p-0.5 shadow-inner",
        fullWidth && "flex w-full",
        className
      )}
    >
      {indicator && indicator.width > 0 && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0.5 rounded-md bg-background shadow-sm transition-[transform,width] duration-300 ease-[cubic-bezier(.22,1.18,.36,1)]"
          style={{
            width: `${indicator.width}px`,
            transform: `translateX(${indicator.left - 2}px)`,
          }}
        />
      )}
      {options.map((option, index) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            ref={(node) => {
              itemRefs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={option.disabled}
            tabIndex={active ? 0 : -1}
            onClick={(event) => onValueChange(option.value, event)}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                event.preventDefault();
                moveFocus(index + 1);
              } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                event.preventDefault();
                moveFocus(index - 1);
              } else if (event.key === "Home") {
                event.preventDefault();
                moveFocus(0);
              } else if (event.key === "End") {
                event.preventDefault();
                moveFocus(options.length - 1);
              }
            }}
            className={cn(
              "focus-ring relative z-10 inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors duration-150 disabled:pointer-events-none disabled:opacity-45",
              fullWidth && "flex-1",
              size === "sm" ? "h-7 px-2.5 text-xs" : "h-8 px-3 text-xs",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground"
            )}
          >
            {option.icon}
            <span>{option.label}</span>
            {option.badge}
          </button>
        );
      })}
    </div>
  );
}
