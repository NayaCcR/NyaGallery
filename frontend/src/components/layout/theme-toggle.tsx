"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Monitor, Moon, Sun } from "lucide-react";
import { useTheme, type Theme } from "@/components/providers/theme-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { THEME_PALETTES } from "@/lib/theme-palettes";
import { useThemePackage } from "@/lib/theme-slots";
import { getTransitionOrigin } from "@/lib/theme-transitions";
import { cn } from "@/lib/utils";

const MODES: Array<{ value: Theme; icon: typeof Sun }> = [
  { value: "light", icon: Sun },
  { value: "dark", icon: Moon },
  { value: "system", icon: Monitor },
];

/** Header control: light / dark / system mode plus a colour palette picker. */
export function ThemeToggle() {
  const { theme, resolved, palette, setTheme, setPalette } = useTheme();
  const { activeTheme, themes, lockedByBuild, setThemePackage } = useThemePackage();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="relative" ref={rootRef}>
      <Button
        variant="ghost"
        size="icon"
        className="control-glow"
        aria-label={t("theme.toggle")}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={t("theme.toggle")}
        onClick={() => setOpen((value) => !value)}
      >
        {resolved === "dark" ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
      </Button>
      {open && (
        <div
          role="dialog"
          aria-label={t("theme.toggle")}
          className="nya-glass-float animate-pop-in absolute right-0 top-full z-50 mt-2 w-72 origin-top-right space-y-3 rounded-xl p-3 text-popover-foreground"
        >
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-muted-foreground">{t("theme.mode")}</div>
            <SegmentedControl
              ariaLabel={t("theme.mode")}
              value={theme}
              onValueChange={(next, event) => {
                if (next !== theme) setTheme(next, getTransitionOrigin(event));
              }}
              fullWidth
              options={MODES.map(({ value, icon: Icon }) => ({
                value,
                label: t(`theme.modes.${value}`),
                icon: <Icon className="h-3.5 w-3.5" />,
              }))}
            />
          </div>
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-muted-foreground">{t("theme.palette")}</div>
            <div className="grid grid-cols-3 gap-1.5">
              {THEME_PALETTES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={palette === item.id}
                  onClick={(event) => {
                    if (item.id !== palette) setPalette(item.id, getTransitionOrigin(event));
                  }}
                  className={cn(
                    "group flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left text-[11px] transition-all duration-150 active:scale-[0.97] focus-ring",
                    palette === item.id
                      ? "border-primary/60 bg-primary/10 font-medium text-foreground shadow-sm"
                      : "border-border/80 hover:border-primary/35 hover:bg-muted/70"
                  )}
                >
                  <span
                    className="grid h-4 w-4 shrink-0 place-items-center rounded-full shadow-sm transition-transform duration-200 group-hover:scale-110"
                    style={{ background: item.swatch }}
                  >
                    {palette === item.id && <Check className="h-2.5 w-2.5 text-white" />}
                  </span>
                  <span className="truncate">{t(`theme.palettes.${item.id}`)}</span>
                </button>
              ))}
            </div>
          </div>
          {!lockedByBuild && themes.length > 1 && (
            <div className="space-y-1.5 border-t border-border/70 pt-2.5">
              <div className="text-[11px] font-medium text-muted-foreground">{t("theme.package")}</div>
              <div className="grid grid-cols-2 gap-1.5">
                {themes.map((pkg) => {
                  const selected = activeTheme.manifest.id === pkg.manifest.id;
                  return (
                    <button
                      key={pkg.manifest.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={(event) => {
                        if (!selected) setThemePackage(pkg.manifest.id, getTransitionOrigin(event));
                      }}
                      className={cn(
                        "group flex items-center gap-2 rounded-lg border px-2 py-1.5 text-left text-[11px] transition-all duration-150 active:scale-[0.97] focus-ring",
                        selected
                          ? "border-primary/60 bg-primary/10 font-medium text-foreground shadow-sm"
                          : "border-border/80 hover:border-primary/35 hover:bg-muted/70"
                      )}
                    >
                      <span
                        className="grid h-4 w-4 shrink-0 place-items-center rounded-md shadow-sm"
                        style={{ background: pkg.manifest.previewGradient }}
                      >
                        {selected && <Check className="h-2.5 w-2.5 text-white drop-shadow" />}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate">{t(pkg.manifest.nameKey)}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
