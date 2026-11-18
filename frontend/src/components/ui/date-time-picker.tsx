"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useI18n } from "@/components/providers/locale-provider";
import { RollingNumberInput } from "@/components/ui/rolling-number-input";
import { cn } from "@/lib/utils";

export interface DateTimePickerProps {
  value: string;
  onValueChange: (value: string) => void;
  mode?: "date" | "datetime";
  ariaLabel: string;
  placeholder?: string;
  min?: string;
  max?: string;
  align?: "start" | "end";
  disabled?: boolean;
  className?: string;
  triggerClassName?: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function parseValue(
  value: string
): { year: number; month: number; day: number; hour: number; minute: number } | null {
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const hour = match[4] !== undefined ? Number(match[4]) : 0;
  const minute = match[5] !== undefined ? Number(match[5]) : 0;
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  return { year, month, day, hour, minute };
}

function formatIso(
  parts: { year: number; month: number; day: number; hour: number; minute: number },
  mode: "date" | "datetime"
): string {
  const date = `${parts.year}-${pad2(parts.month + 1)}-${pad2(parts.day)}`;
  return mode === "datetime" ? `${date}T${pad2(parts.hour)}:${pad2(parts.minute)}` : date;
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

export function DateTimePicker({
  value,
  onValueChange,
  mode = "date",
  ariaLabel,
  placeholder,
  min,
  max,
  align = "start",
  disabled = false,
  className,
  triggerClassName,
}: DateTimePickerProps) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const parsed = useMemo(() => parseValue(value), [value]);
  const today = useMemo(() => new Date(), []);

  const [viewYear, setViewYear] = useState(() => parsed?.year ?? today.getFullYear());
  const [viewMonth, setViewMonth] = useState(() => parsed?.month ?? today.getMonth());

  useEffect(() => {
    if (parsed) {
      setViewYear(parsed.year);
      setViewMonth(parsed.month);
    }
  }, [parsed]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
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
  }, [open]);

  const monthLabel = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" }).format(
        new Date(viewYear, viewMonth, 1)
      ),
    [locale, viewYear, viewMonth]
  );

  const weekdays = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(locale, { weekday: "narrow" });
    return Array.from({ length: 7 }, (_, idx) => fmt.format(new Date(2024, 0, 7 + idx)));
  }, [locale]);

  const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
  const totalDays = daysInMonth(viewYear, viewMonth);
  const cells: Array<number | null> = [
    ...Array.from({ length: firstWeekday }, () => null),
    ...Array.from({ length: totalDays }, (_, idx) => idx + 1),
  ];

  const minDate = min ? min.slice(0, 10) : null;
  const maxDate = max ? max.slice(0, 10) : null;

  const stepMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  const selectDay = (day: number) => {
    const next = formatIso(
      {
        year: viewYear,
        month: viewMonth,
        day,
        hour: parsed?.hour ?? 0,
        minute: parsed?.minute ?? 0,
      },
      mode
    );
    onValueChange(next);
    if (mode === "date") setOpen(false);
  };

  const updateTime = (hour: number, minute: number) => {
    const now = new Date();
    const base = parsed ?? {
      year: now.getFullYear(),
      month: now.getMonth(),
      day: now.getDate(),
      hour: 0,
      minute: 0,
    };
    onValueChange(
      formatIso(
        {
          ...base,
          hour: Math.min(23, Math.max(0, hour)),
          minute: Math.min(59, Math.max(0, minute)),
        },
        "datetime"
      )
    );
  };

  const pickToday = () => {
    const now = new Date();
    const parts = {
      year: now.getFullYear(),
      month: now.getMonth(),
      day: now.getDate(),
      hour: now.getHours(),
      minute: now.getMinutes(),
    };
    setViewYear(parts.year);
    setViewMonth(parts.month);
    onValueChange(formatIso(parts, mode));
    if (mode === "date") setOpen(false);
  };

  const displayText = parsed
    ? mode === "datetime"
      ? `${parsed.year}-${pad2(parsed.month + 1)}-${pad2(parsed.day)} ${pad2(parsed.hour)}:${pad2(parsed.minute)}`
      : `${parsed.year}-${pad2(parsed.month + 1)}-${pad2(parsed.day)}`
    : "";

  return (
    <div ref={rootRef} className={cn("relative w-full", className)}>
      <div
        className={cn(
          "nya-input-alive flex h-9 w-full items-center gap-1 rounded-lg border border-input bg-card/85 px-2.5 text-sm shadow-sm transition-all",
          open && "border-primary/55 shadow-[0_0_20px_-4px_hsl(var(--primary)/0.35)]",
          disabled && "pointer-events-none opacity-50",
          triggerClassName
        )}
      >
        <button
          type="button"
          aria-label={ariaLabel}
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => setOpen((prev) => !prev)}
          className="focus-ring flex min-w-0 flex-1 items-center gap-2 text-left text-xs outline-none"
        >
          <CalendarDays
            className={cn(
              "h-3.5 w-3.5 shrink-0 transition-colors",
              open || displayText ? "text-primary" : "text-muted-foreground"
            )}
          />
          <span
            className={cn(
              "truncate tabular-nums",
              displayText ? "font-mono text-foreground" : "text-muted-foreground"
            )}
          >
            {displayText || placeholder || ariaLabel}
          </span>
        </button>
        {value && !disabled && (
          <button
            type="button"
            aria-label={t("common.clear")}
            onClick={(event) => {
              event.stopPropagation();
              onValueChange("");
            }}
            className="grid h-5 w-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>

      {open && (
        <div
          role="dialog"
          aria-label={ariaLabel}
          className={cn(
            "nya-glass-float animate-pop-in absolute top-[calc(100%+0.45rem)] z-50 w-[18.5rem] rounded-2xl p-3 text-popover-foreground",
            align === "end" ? "right-0 origin-top-right" : "left-0 origin-top-left"
          )}
        >
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => stepMonth(-1)}
              aria-label="Previous month"
              className="grid h-7 w-7 place-items-center rounded-lg text-muted-foreground transition-all hover:bg-muted hover:text-foreground active:scale-90"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <div className="text-xs font-semibold tracking-tight">{monthLabel}</div>
            <button
              type="button"
              onClick={() => stepMonth(1)}
              aria-label="Next month"
              className="grid h-7 w-7 place-items-center rounded-lg text-muted-foreground transition-all hover:bg-muted hover:text-foreground active:scale-90"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <div className="mb-1 grid grid-cols-7 text-center text-[10px] font-medium text-muted-foreground">
            {weekdays.map((day, idx) => (
              <span key={idx} className="py-1">
                {day}
              </span>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-0.5 text-xs">
            {cells.map((day, idx) => {
              if (day === null) return <span key={`e-${idx}`} />;
              const cellIso = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(day)}`;
              const isSelected =
                parsed?.year === viewYear && parsed?.month === viewMonth && parsed?.day === day;
              const isToday =
                today.getFullYear() === viewYear &&
                today.getMonth() === viewMonth &&
                today.getDate() === day;
              const outOfRange =
                Boolean(minDate && cellIso < minDate) || Boolean(maxDate && cellIso > maxDate);
              return (
                <button
                  key={cellIso}
                  type="button"
                  disabled={outOfRange}
                  onClick={() => selectDay(day)}
                  className={cn(
                    "relative grid h-8 w-full place-items-center rounded-lg font-mono text-xs tabular-nums transition-all duration-200 active:scale-90 disabled:pointer-events-none disabled:opacity-30",
                    isSelected
                      ? "bg-primary font-semibold text-primary-foreground shadow-[0_4px_14px_hsl(var(--primary)/0.42)]"
                      : "text-foreground hover:bg-primary/15 hover:text-primary"
                  )}
                >
                  {day}
                  {isToday && !isSelected && (
                    <span className="absolute bottom-1 h-1 w-1 rounded-full bg-primary" />
                  )}
                </button>
              );
            })}
          </div>

          {mode === "datetime" && (
            <div className="mt-3 flex items-center justify-between gap-2 border-t border-border/70 pt-2.5 text-xs">
              <span className="font-medium text-muted-foreground">{t("common.time")}</span>
              <div className="flex items-center gap-1.5">
                <RollingNumberInput
                  ariaLabel="Hour"
                  value={parsed?.hour ?? 0}
                  min={0}
                  max={23}
                  onValueChange={(next) => updateTime(typeof next === "number" ? next : 0, parsed?.minute ?? 0)}
                  className="h-8 w-[4.75rem]"
                />
                <span className="font-mono text-muted-foreground">:</span>
                <RollingNumberInput
                  ariaLabel="Minute"
                  value={parsed?.minute ?? 0}
                  min={0}
                  max={59}
                  onValueChange={(next) => updateTime(parsed?.hour ?? 0, typeof next === "number" ? next : 0)}
                  className="h-8 w-[4.75rem]"
                />
              </div>
            </div>
          )}

          <div className="mt-3 flex items-center justify-between gap-2 border-t border-border/70 pt-2.5 text-xs">
            <button
              type="button"
              onClick={pickToday}
              className="rounded-md px-2 py-1 font-medium text-primary transition-colors hover:bg-primary/10"
            >
              {mode === "datetime" ? t("common.now") : t("common.today")}
            </button>
            <div className="flex items-center gap-1">
              {value && (
                <button
                  type="button"
                  onClick={() => {
                    onValueChange("");
                    setOpen(false);
                  }}
                  className="rounded-md px-2 py-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  {t("common.clear")}
                </button>
              )}
              {mode === "datetime" && (
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="rounded-md bg-primary px-2.5 py-1 font-medium text-primary-foreground shadow-sm transition-transform active:scale-95"
                >
                  {t("common.done")}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
