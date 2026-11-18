"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { cn } from "@/lib/utils";

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

export interface RollingNumberInputProps {
  value: number | "";
  onValueChange: (value: number | "") => void;
  min?: number;
  max?: number;
  step?: number;
  allowEmpty?: boolean;
  suffix?: ReactNode;
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
}

function clampValue(next: number, min?: number, max?: number, step = 1): number {
  const precision = String(step).includes(".") ? String(step).split(".")[1].length : 0;
  const rounded = precision > 0 ? Number(next.toFixed(precision)) : Math.round(next);
  const low = min ?? -Number.MAX_SAFE_INTEGER;
  const high = max ?? Number.MAX_SAFE_INTEGER;
  return Math.min(high, Math.max(low, rounded));
}

export function RollingNumberInput({
  value,
  onValueChange,
  min = 0,
  max,
  step = 1,
  allowEmpty = false,
  suffix,
  placeholder = "0",
  ariaLabel,
  disabled = false,
  className,
}: RollingNumberInputProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value === "" ? "" : String(value));
  const [pulseDir, setPulseDir] = useState<"up" | "down" | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const pulseTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!editing) setDraft(value === "" ? "" : String(value));
  }, [value, editing]);

  useEffect(() => {
    return () => {
      if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
    };
  }, []);

  const triggerPulse = (dir: "up" | "down") => {
    setPulseDir(dir);
    if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
    pulseTimerRef.current = window.setTimeout(() => setPulseDir(null), 300);
  };

  const stepBy = (delta: number) => {
    if (disabled) return;
    const base = value === "" ? (min ?? 0) : value;
    const next = clampValue(base + delta, min, max, step);
    if (next !== value) {
      triggerPulse(delta > 0 ? "up" : "down");
      onValueChange(next);
    }
    setEditing(false);
  };

  const commitDraft = () => {
    setEditing(false);
    const trimmed = draft.trim();
    if (trimmed === "") {
      if (allowEmpty) {
        onValueChange("");
      } else {
        const fallback = clampValue(min ?? 0, min, max, step);
        onValueChange(fallback);
        setDraft(String(fallback));
      }
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setDraft(value === "" ? "" : String(value));
      return;
    }
    const clamped = clampValue(parsed, min, max, step);
    onValueChange(clamped);
    setDraft(String(clamped));
  };

  const startEditing = () => {
    if (disabled) return;
    setDraft(value === "" ? "" : String(value));
    setEditing(true);
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  };

  const displayText = value === "" ? "" : String(value);
  const chars = displayText.split("");
  const atMin = value !== "" && min !== undefined && value <= min;
  const atMax = value !== "" && max !== undefined && value >= max;

  return (
    <div
      className={cn(
        "nya-input-alive relative flex h-9 w-full items-center overflow-hidden rounded-lg border border-input bg-background text-sm shadow-sm",
        disabled && "pointer-events-none opacity-50",
        className
      )}
      onWheel={(event) => {
        if (
          disabled ||
          (document.activeElement !== event.currentTarget &&
            !event.currentTarget.contains(document.activeElement))
        ) {
          return;
        }
        event.preventDefault();
        stepBy(event.deltaY < 0 ? step : -step);
      }}
    >
      {editing ? (
        <input
          ref={inputRef}
          type="text"
          inputMode="decimal"
          aria-label={ariaLabel}
          value={draft}
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commitDraft}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitDraft();
            } else if (event.key === "Escape") {
              setEditing(false);
              setDraft(value === "" ? "" : String(value));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              stepBy(event.shiftKey ? step * 10 : step);
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              stepBy(event.shiftKey ? -step * 10 : -step);
            }
          }}
          className="nya-raw-input h-full min-w-0 flex-1 bg-transparent pl-3 pr-1 font-mono text-sm tabular-nums outline-none"
        />
      ) : (
        <button
          type="button"
          aria-label={ariaLabel}
          disabled={disabled}
          onClick={startEditing}
          onKeyDown={(event) => {
            if (event.key === "ArrowUp") {
              event.preventDefault();
              stepBy(event.shiftKey ? step * 10 : step);
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              stepBy(event.shiftKey ? -step * 10 : -step);
            } else if (/^[0-9.-]$/.test(event.key)) {
              event.preventDefault();
              setDraft(event.key);
              setEditing(true);
              window.requestAnimationFrame(() => inputRef.current?.focus());
            } else if (event.key === "Backspace" && allowEmpty) {
              event.preventDefault();
              onValueChange("");
            }
          }}
          className="flex h-full min-w-0 flex-1 cursor-text items-center pl-3 pr-1 text-left font-mono text-sm tabular-nums outline-none"
        >
          {chars.length === 0 ? (
            <span className="text-muted-foreground">{placeholder}</span>
          ) : (
            <span
              className={cn(
                "inline-flex items-center leading-none transition-colors duration-200",
                pulseDir && "text-primary"
              )}
            >
              {chars.map((char, idx) => {
                const posFromRight = chars.length - 1 - idx;
                if (char >= "0" && char <= "9") {
                  const digit = Number(char);
                  return (
                    <span
                      key={`d-${posFromRight}`}
                      aria-hidden="true"
                      className="relative inline-block h-[1.25em] w-[0.65em] overflow-hidden align-middle"
                    >
                      <span
                        className="nya-odometer-col flex flex-col items-center will-change-transform"
                        style={{
                          transform: `translate3d(0, ${-digit * 10}%, 0)`,
                        }}
                      >
                        {DIGITS.map((n) => (
                          <span key={n} className="grid h-[1.25em] place-items-center leading-none">
                            {n}
                          </span>
                        ))}
                      </span>
                    </span>
                  );
                }
                return (
                  <span key={`c-${posFromRight}-${char}`} aria-hidden="true" className="inline-block">
                    {char}
                  </span>
                );
              })}
              <span className="sr-only">{displayText}</span>
            </span>
          )}
        </button>
      )}

      {suffix && (
        <span className="pointer-events-none shrink-0 pr-2 text-xs text-muted-foreground">
          {suffix}
        </span>
      )}

      <div className="flex h-full shrink-0 flex-col border-l border-border/75 bg-muted/25">
        <button
          type="button"
          tabIndex={-1}
          aria-label="Increase"
          disabled={disabled || atMax}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => stepBy(event.shiftKey ? step * 10 : step)}
          className="grid w-7 flex-1 place-items-center text-muted-foreground transition-all duration-150 hover:bg-primary/15 hover:text-primary active:scale-90 disabled:pointer-events-none disabled:opacity-35"
        >
          <ChevronUp className="h-3 w-3" />
        </button>
        <span className="h-px bg-border/70" />
        <button
          type="button"
          tabIndex={-1}
          aria-label="Decrease"
          disabled={disabled || atMin}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => stepBy(event.shiftKey ? -step * 10 : -step)}
          className="grid w-7 flex-1 place-items-center text-muted-foreground transition-all duration-150 hover:bg-primary/15 hover:text-primary active:scale-90 disabled:pointer-events-none disabled:opacity-35"
        >
          <ChevronDown className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
}
