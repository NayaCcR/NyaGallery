import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { cn } from "@/lib/utils";

export function FilterPill({
  label,
  checked,
  onCheckedChange,
  title,
}: {
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  title?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={title ?? label}
      title={title ?? label}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "focus-ring inline-flex h-8 shrink-0 select-none items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs font-medium transition-all duration-150 active:scale-[0.97]",
        checked
          ? "bg-primary/10 text-foreground"
          : "text-muted-foreground hover:bg-muted hover:text-foreground"
      )}
    >
      <span>{label}</span>
      <span
        className={cn(
          "relative inline-flex h-4 w-7 items-center rounded-full transition-colors duration-200",
          checked ? "bg-primary" : "bg-muted-foreground/30"
        )}
      >
        <span
          className={cn(
            "inline-block h-3 w-3 rounded-full bg-white shadow transition-transform duration-300 ease-[cubic-bezier(.34,1.56,.64,1)]",
            checked ? "translate-x-3.5" : "translate-x-0.5"
          )}
        />
      </span>
    </button>
  );
}

/** R-18 / AI quick toggles bound to account preferences (guests: AI only, kept locally). */
export function ContentFilterToggles({
  guestShowAi,
  onGuestShowAiChange,
}: {
  guestShowAi: boolean;
  onGuestShowAiChange: (next: boolean) => void;
}) {
  const { t } = useI18n();
  const { user, updatePreferences } = useAuth();

  if (!user) {
    return (
      <FilterPill label="AI" checked={guestShowAi} onCheckedChange={onGuestShowAiChange} title={t("显示 AI 作品", "Show AI works")} />
    );
  }

  return (
    <div className="flex items-center gap-0.5">
      <FilterPill
        label="R-18"
        checked={user.preferences.show_r18}
        onCheckedChange={(v) => void updatePreferences({ show_r18: v })}
        title={t("显示 R-18 作品", "Show R-18 works")}
      />
      <FilterPill
        label="AI"
        checked={user.preferences.show_ai}
        onCheckedChange={(v) => void updatePreferences({ show_ai: v })}
        title={t("显示 AI 作品", "Show AI works")}
      />
    </div>
  );
}
