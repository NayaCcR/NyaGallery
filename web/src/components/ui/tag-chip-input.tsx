import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FloatingPanel } from "@nayaccr/ui";
import { TagChip } from "@/components/ui/tag-chip";
import { api } from "@/lib/api";
import { cn, tagCategory } from "@/lib/utils";
import { tagToneStyle } from "@/lib/tag-style";

export interface TagChipInputProps {
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}

export function TagChipInput({
  value,
  onChange,
  placeholder = "输入标签后按回车或空格添加…",
  className,
  disabled = false,
}: TagChipInputProps) {
  const [draft, setDraft] = useState("");
  const [focused, setFocused] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const trimmed = draft.trim();
  const suggestQuery = useQuery({
    queryKey: ["tags", "suggest", trimmed],
    queryFn: () => api.suggestTags(trimmed, 10),
    enabled: focused && trimmed.length >= 1,
    staleTime: 15_000,
  });

  const existingLower = new Set(value.map((t) => t.toLowerCase()));
  const suggestions = (suggestQuery.data || []).filter(
    (item) => !existingLower.has(item.name.toLowerCase())
  );

  useEffect(() => {
    setActiveIdx(0);
  }, [trimmed, suggestions.length]);

  const closeMenu = useCallback(() => setFocused(false), []);

  const addTags = (raw: string) => {
    const parts = raw
      .split(/[\s,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    const next = [...value];
    const seen = new Set(next.map((t) => t.toLowerCase()));
    for (const part of parts) {
      const key = part.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        next.push(part);
      }
    }
    onChange(next);
    setDraft("");
  };

  const removeTag = (tag: string) => {
    onChange(value.filter((t) => t !== tag));
  };

  const showMenu = focused && trimmed.length >= 1 && suggestions.length > 0;

  return (
    <div ref={wrapRef} className={cn("relative", className)}>
      <div
        onClick={() => inputRef.current?.focus()}
        className={cn(
          "flex min-h-[40px] flex-wrap items-center gap-1.5 rounded-xl border border-input bg-background/85 px-2.5 py-1.5 transition-colors",
          focused && "border-primary/60 ring-2 ring-primary/15",
          disabled && "pointer-events-none opacity-60"
        )}
      >
        {value.map((tag) => (
          <TagChip
            key={tag}
            tag={tag}
            size="sm"
            showCategory
            onRemove={disabled ? undefined : removeTag}
          />
        ))}
        <input
          ref={inputRef}
          type="text"
          disabled={disabled}
          value={draft}
          onFocus={() => setFocused(true)}
          onChange={(e) => setDraft(e.target.value)}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text");
            if (/[\s,，\n]/.test(pasted)) {
              e.preventDefault();
              addTags(draft + " " + pasted);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" && showMenu) {
              e.preventDefault();
              setActiveIdx((i) => (i + 1) % suggestions.length);
              return;
            }
            if (e.key === "ArrowUp" && showMenu) {
              e.preventDefault();
              setActiveIdx((i) => (i - 1 + suggestions.length) % suggestions.length);
              return;
            }
            if (e.key === "Enter" || e.key === "," || e.key === " ") {
              if (e.key === "Enter" && showMenu && suggestions[activeIdx]) {
                e.preventDefault();
                addTags(suggestions[activeIdx].name);
                return;
              }
              if (trimmed) {
                e.preventDefault();
                addTags(trimmed);
              }
              return;
            }
            if (e.key === "Backspace" && draft === "" && value.length > 0) {
              e.preventDefault();
              onChange(value.slice(0, -1));
            }
            if (e.key === "Escape") {
              setFocused(false);
            }
          }}
          onBlur={() => {
            // Defer commit slightly so suggestion clicks inside the portaled menu register first.
            setTimeout(() => {
              const active = document.activeElement;
              const inWrap = Boolean(wrapRef.current?.contains(active));
              const inPortal = Boolean(active instanceof Element && active.closest('[data-nya-floating-portal="true"]'));
              if (!inWrap && !inPortal) {
                if (draft.trim()) addTags(draft);
                setFocused(false);
              }
            }, 120);
          }}
          placeholder={value.length === 0 ? placeholder : "继续输入…"}
          className="min-w-[120px] flex-1 bg-transparent py-0.5 text-xs text-foreground outline-none placeholder:text-muted-foreground/75"
        />
      </div>

      <FloatingPanel
        open={showMenu}
        anchorRef={wrapRef}
        onClose={closeMenu}
        exactAnchorWidth
        minWidth={180}
        maxWidth={560}
        role="listbox"
        ariaLabel="标签建议"
        className="nya-glass-float animate-nya-pop-in overflow-y-auto rounded-xl border border-border/80 bg-card/98 p-1 shadow-xl backdrop-blur-md"
      >
        <div className="max-h-56 space-y-0.5 overflow-y-auto">
          {suggestions.map((sug, idx) => {
            const zhLabel = sug.labels?.["zh-CN"] || sug.labels?.zh;
            const cat = sug.category || tagCategory(sug.name);
            return (
              <button
                key={sug.name}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  addTags(sug.name);
                }}
                onMouseEnter={() => setActiveIdx(idx)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                  idx === activeIdx
                    ? "bg-primary/15 text-foreground"
                    : "text-foreground/85 hover:bg-muted/60"
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{
                      backgroundColor: (tagToneStyle(cat) as Record<string, string>)["--tag-dot"],
                    }}
                  />
                  <span className="truncate font-mono">{sug.name}</span>
                </span>
                {zhLabel && (
                  <span className="shrink-0 text-[11px] text-muted-foreground">{zhLabel}</span>
                )}
              </button>
            );
          })}
        </div>
      </FloatingPanel>
    </div>
  );
}
