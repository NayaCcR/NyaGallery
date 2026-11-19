"use client";

import { RollingNumberInput } from "@/components/ui/rolling-number-input";
import { SelectMenu } from "@/components/ui/select-menu";
import { useI18n } from "@/components/providers/locale-provider";
import { cn } from "@/lib/utils";

export function LimitGrid({
  title,
  concurrency,
  requests,
  bytesMiB,
  onConcurrency,
  onRequests,
  onBytesMiB,
}: {
  title: string;
  concurrency: number;
  requests: number;
  bytesMiB: number;
  onConcurrency: (value: number) => void;
  onRequests: (value: number) => void;
  onBytesMiB: (value: number) => void;
}) {
  const { t } = useI18n();

  return (
    <div className="space-y-2 rounded-xl border border-border/80 bg-muted/15 p-3">
      <div className="text-xs text-muted-foreground">{title}</div>
      <div className="grid gap-3 md:grid-cols-3">
        <NumberField label={t("admin.security.concurrency")} value={concurrency} onChange={onConcurrency} />
        <NumberField label={t("admin.security.requestsPerMinute")} value={requests} onChange={onRequests} />
        <NumberField label={t("admin.security.trafficPerMinute")} value={bytesMiB} suffix="MiB" onChange={onBytesMiB} />
      </div>
    </div>
  );
}

export function ToggleField({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex h-9 items-center justify-between gap-3 rounded-lg border border-border/80 bg-card/70 px-3 text-sm transition-colors hover:border-primary/35">
      <span className="min-w-0 truncate">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={cn(
          "nya-switch relative inline-flex h-5 w-9 shrink-0 items-center rounded-full focus-ring",
          checked ? "bg-primary" : "bg-muted-foreground/30"
        )}
      >
        <span
          className={cn(
            "inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform duration-300 ease-[cubic-bezier(.34,1.56,.64,1)]",
            checked ? "translate-x-4" : "translate-x-0.5"
          )}
        />
      </button>
    </div>
  );
}

export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
  placeholder,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  placeholder?: string;
}) {
  return (
    <div className="space-y-1.5">
      <span className="block text-xs text-muted-foreground">{label}</span>
      <SelectMenu
        ariaLabel={label}
        value={value}
        onValueChange={onChange}
        options={options}
        placeholder={placeholder}
        align="start"
        fullWidth
      />
    </div>
  );
}

export function NumberField({
  label,
  value,
  onChange,
  suffix,
  min = 0,
  max,
  step = 1,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  suffix?: string;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <div className="space-y-1.5">
      <span className="block text-xs text-muted-foreground">{label}</span>
      <RollingNumberInput
        ariaLabel={label}
        value={value}
        min={min}
        max={max}
        step={step}
        suffix={suffix}
        onValueChange={(next) => onChange(typeof next === "number" ? next : min)}
      />
    </div>
  );
}

export function TextAreaField({
  label,
  value,
  onChange,
  rows,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  rows: number;
}) {
  return (
    <label className="space-y-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={rows}
        className="w-full resize-y rounded-lg border border-input bg-background px-3 py-2 font-mono text-xs shadow-sm focus-ring"
      />
    </label>
  );
}

export function EmptyLine({ text }: { text: string }) {
  return <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{text}</div>;
}
