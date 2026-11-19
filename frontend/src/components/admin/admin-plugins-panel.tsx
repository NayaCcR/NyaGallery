"use client";

import { useRef, useState } from "react";
import {
  AlertTriangle,
  BadgeCheck,
  Boxes,
  CheckCircle2,
  FileArchive,
  FolderOpen,
  FolderSearch,
  Globe,
  Loader2,
  PackagePlus,
  Puzzle,
  RefreshCw,
  RotateCw,
  Sparkles,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import { SyncCard, SyncNotice } from "@/components/admin/admin-sync-shared";
import { EmptyLine } from "@/components/admin/admin-fields";
import { useI18n } from "@/components/providers/locale-provider";
import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { usePlugins } from "@/hooks/use-plugins";
import { ApiError, NyaApi } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { PluginItem } from "@/lib/types";

type InstallMode = "file" | "url";

function isNyaPluginFilename(name: string): boolean {
  return name.trim().toLowerCase().endsWith(".nyaplugin");
}

function isValidNyaPluginUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return decodeURIComponent(parsed.pathname).toLowerCase().endsWith(".nyaplugin");
  } catch {
    return false;
  }
}

function formatPackageSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Admin -> Plugins: list official and third-party plugins, toggle, hot-scan, hot-reload, hot-unload, and reserved .nyaplugin install. */
export function AdminPluginsPanel() {
  const { t } = useI18n();
  const toast = useToast();
  const plugins = usePlugins();
  const [busy, setBusy] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [installOpen, setInstallOpen] = useState(false);
  const items = plugins.data?.items ?? [];
  const official = items.filter((item) => item.official);
  const community = items.filter((item) => !item.official);

  async function toggle(item: PluginItem) {
    setBusy(item.name);
    try {
      const result = await NyaApi.setPluginEnabled(item.name, !item.enabled);
      if (plugins.data && result.item) {
        plugins.setData({
          ...plugins.data,
          disabled_sections: result.disabled_sections,
          items: plugins.data.items.map((entry) => (entry.name === item.name ? result.item! : entry)),
        });
      }
      toast.success(
        t(item.enabled ? "admin.plugins.disabledToast" : "admin.plugins.enabledToast", {
          name: item.title || item.name,
        })
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  async function scan() {
    setScanning(true);
    try {
      const result = await NyaApi.scanPlugins();
      if (plugins.data) {
        plugins.setData({
          ...plugins.data,
          items: result.items,
          disabled_sections: result.disabled_sections,
        });
      }
      if (result.discovered.length > 0) {
        toast.success(t("admin.plugins.scanFound", { count: result.discovered.length }));
      } else if (result.failed.length > 0) {
        toast.error(t("admin.plugins.scanFailed", { count: result.failed.length }));
      } else {
        toast.success(t("admin.plugins.scanNone"));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setScanning(false);
    }
  }

  async function reload(item: PluginItem) {
    setBusy(item.name);
    try {
      const result = await NyaApi.reloadPlugin(item.name);
      if (plugins.data) {
        plugins.setData({
          ...plugins.data,
          items: result.items,
          disabled_sections: result.disabled_sections,
        });
      }
      toast.success(t("admin.plugins.reloadedToast", { name: item.title || item.name }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  async function unload(item: PluginItem) {
    if (!confirm(t("admin.plugins.unloadConfirm", { name: item.title || item.name }))) return;
    setBusy(item.name);
    try {
      const result = await NyaApi.unloadPlugin(item.name, false);
      if (plugins.data) {
        plugins.setData({
          ...plugins.data,
          items: result.items,
          disabled_sections: result.disabled_sections,
        });
      }
      toast.success(t("admin.plugins.unloadedToast", { name: item.title || item.name }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <SyncCard
        icon={Puzzle}
        title={t("admin.plugins.title")}
        description={t("admin.plugins.description", { version: plugins.data?.core_version ?? "?" })}
        actions={
          <Button
            variant="outline"
            size="sm"
            disabled={plugins.isFetching}
            onClick={() => void plugins.refetch()}
            aria-label={t("admin.ops.refresh")}
            title={t("admin.ops.refresh")}
            className="group"
          >
            <RefreshCw className={cn("h-4 w-4 transition-transform duration-500 ease-[cubic-bezier(.34,1.56,.64,1)] group-hover:rotate-180", plugins.isFetching && "animate-spin")} />
          </Button>
        }
      >
        {plugins.data && !plugins.data.available && (
          <SyncNotice>{t("admin.plugins.unavailable")}</SyncNotice>
        )}
        <SyncNotice tone="info">{t("admin.plugins.coreHint")}</SyncNotice>
      </SyncCard>

      <SyncCard
        icon={BadgeCheck}
        title={t("admin.plugins.official", { count: official.length })}
        description={t("admin.plugins.officialHint")}
      >
        {plugins.isPending ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {official.map((item) => (
              <PluginCard
                key={item.name}
                item={item}
                busy={busy === item.name}
                onToggle={() => void toggle(item)}
              />
            ))}
          </div>
        )}
      </SyncCard>

      <SyncCard
        icon={Boxes}
        title={t("admin.plugins.community", { count: community.length })}
        description={t("admin.plugins.communityHint")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={scanning}
              onClick={() => void scan()}
              className="group gap-1.5"
            >
              {scanning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderSearch className="h-3.5 w-3.5 transition-transform duration-300 group-hover:scale-110" />}
              {t("admin.plugins.scan")}
            </Button>
            <Button size="sm" onClick={() => setInstallOpen(true)} className="group gap-1.5">
              <PackagePlus className="h-3.5 w-3.5 transition-transform duration-300 group-hover:-rotate-6 group-hover:scale-110" />
              {t("admin.plugins.install")}
            </Button>
          </div>
        }
      >
        {community.length === 0 ? (
          <EmptyLine text={t("admin.plugins.communityEmpty")} />
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {community.map((item) => (
              <PluginCard
                key={item.name}
                item={item}
                busy={busy === item.name}
                onToggle={() => void toggle(item)}
                onReload={() => void reload(item)}
                onUnload={() => void unload(item)}
              />
            ))}
          </div>
        )}
        <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-[11px] leading-5 text-muted-foreground">
          <FolderOpen className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{t("admin.plugins.installHint")}</span>
        </div>
      </SyncCard>

      <InstallPluginDialog open={installOpen} onClose={() => setInstallOpen(false)} />
    </div>
  );
}

function InstallPluginDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<InstallMode>("file");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [remoteUrl, setRemoteUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [reservedFeedback, setReservedFeedback] = useState<string | null>(null);

  const trimmedUrl = remoteUrl.trim();
  const urlValid = trimmedUrl.length > 0 && isValidNyaPluginUrl(trimmedUrl);
  const urlInvalid = trimmedUrl.length > 0 && !urlValid;

  function pickFile(file: File | null | undefined) {
    setReservedFeedback(null);
    if (!file) return;
    if (!isNyaPluginFilename(file.name)) {
      setSelectedFile(null);
      setFileError(t("admin.plugins.installOnlyNyaPlugin"));
      return;
    }
    setFileError(null);
    setSelectedFile(file);
  }

  async function submitInstall() {
    setReservedFeedback(null);
    if (mode === "file") {
      if (!selectedFile) {
        setFileError(t("admin.plugins.installFileRequired"));
        return;
      }
      setSubmitting(true);
      try {
        await NyaApi.installPluginFile(selectedFile);
        toast.success(t("admin.plugins.installReservedToast"));
      } catch (error) {
        if (error instanceof ApiError && error.status === 501) {
          const msg = t("admin.plugins.installReservedToast");
          setReservedFeedback(msg);
          toast.push(msg, "default");
        } else {
          toast.error(error instanceof Error ? error.message : String(error));
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!urlValid) return;
    setSubmitting(true);
    try {
      await NyaApi.installPluginUrl(trimmedUrl);
      toast.success(t("admin.plugins.installReservedToast"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 501) {
        const msg = t("admin.plugins.installReservedToast");
        setReservedFeedback(msg);
        toast.push(msg, "default");
      } else {
        toast.error(error instanceof Error ? error.message : String(error));
      }
    } finally {
      setSubmitting(false);
    }
  }

  const canSubmit = !submitting && (mode === "file" ? Boolean(selectedFile) : urlValid);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("admin.plugins.installTitle")}
      description={t("admin.plugins.installDescription")}
      className="max-w-xl"
    >
      <div className="space-y-4">
        <div className="flex items-start gap-2.5 rounded-xl border border-primary/30 bg-primary/5 px-3 py-2.5 text-xs leading-5 text-muted-foreground">
          <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-medium text-foreground">
              <span>{t("admin.plugins.installReservedBadge")}</span>
              <span className="rounded-full border border-primary/35 bg-primary/10 px-2 py-0.5 font-mono text-[10px] text-primary">
                .nyaplugin
              </span>
            </div>
            <p>{t("admin.plugins.installReservedHint")}</p>
          </div>
        </div>

        <SegmentedControl
          ariaLabel={t("admin.plugins.installTitle")}
          value={mode}
          onValueChange={(next) => {
            setMode(next);
            setReservedFeedback(null);
          }}
          fullWidth
          options={[
            {
              value: "file",
              label: t("admin.plugins.installLocalTab"),
              icon: <FileArchive className="h-3.5 w-3.5" />,
            },
            {
              value: "url",
              label: t("admin.plugins.installRemoteTab"),
              icon: <Globe className="h-3.5 w-3.5" />,
            },
          ]}
        />

        {mode === "file" ? (
          <div key="install-file" className="animate-fade-up space-y-2.5">
            <div
              onDragOver={(event) => {
                event.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragActive(false);
                pickFile(event.dataTransfer.files?.[0]);
              }}
              className={cn(
                "flex flex-col items-center justify-center gap-2.5 rounded-xl border-2 border-dashed p-6 text-center transition-all duration-300",
                dragActive
                  ? "scale-[1.01] border-primary bg-primary/10 shadow-[0_0_24px_hsl(var(--primary)/0.2)]"
                  : "border-border bg-muted/25 hover:border-primary/40 hover:bg-muted/40"
              )}
            >
              <span className="grid h-11 w-11 place-items-center rounded-xl bg-background text-primary shadow-sm">
                <UploadCloud className="h-5 w-5" />
              </span>
              <div className="text-xs">
                <span>{t("admin.plugins.installDropText")}</span>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="ml-1 font-medium text-primary underline-offset-4 hover:underline"
                >
                  {t("admin.plugins.installPickFile")}
                </button>
              </div>
              <p className="text-[11px] text-muted-foreground">{t("admin.plugins.installOnlyNyaPlugin")}</p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".nyaplugin"
                className="hidden"
                onChange={(event) => {
                  pickFile(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
            </div>

            {selectedFile && (
              <div className="animate-slide-down flex items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/5 px-3 py-2 text-xs">
                <div className="flex min-w-0 items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                  <span className="truncate font-mono font-medium">{selectedFile.name}</span>
                  <span className="shrink-0 text-muted-foreground">{formatPackageSize(selectedFile.size)}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedFile(null);
                    setReservedFeedback(null);
                  }}
                  aria-label={t("common.close")}
                  className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {fileError && (
              <p className="animate-slide-down flex items-center gap-1.5 text-xs text-destructive">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{fileError}</span>
              </p>
            )}
          </div>
        ) : (
          <div key="install-url" className="animate-fade-up space-y-2">
            <label htmlFor="plugin_remote_url" className="block text-xs font-medium text-foreground">
              {t("admin.plugins.installUrlLabel")}
            </label>
            <Input
              id="plugin_remote_url"
              type="url"
              value={remoteUrl}
              onChange={(event) => {
                setRemoteUrl(event.target.value);
                setReservedFeedback(null);
              }}
              placeholder="https://example.com/releases/my-plugin.nyaplugin"
            />
            {urlInvalid ? (
              <p className="animate-slide-down flex items-center gap-1.5 text-xs text-destructive">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{t("admin.plugins.installUrlInvalid")}</span>
              </p>
            ) : (
              <p className="text-[11px] text-muted-foreground">{t("admin.plugins.installUrlHint")}</p>
            )}
          </div>
        )}

        {reservedFeedback && (
          <div className="animate-slide-down rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
            {reservedFeedback}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-border/70 pt-3">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button size="sm" disabled={!canSubmit} onClick={() => void submitInstall()}>
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PackagePlus className="h-3.5 w-3.5" />}
            {t("admin.plugins.installSubmit")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function PluginCard({
  item,
  busy,
  onToggle,
  onReload,
  onUnload,
}: {
  item: PluginItem;
  busy: boolean;
  onToggle: () => void;
  onReload?: () => void;
  onUnload?: () => void;
}) {
  const { t } = useI18n();
  const broken = Boolean(item.error) && !item.version;
  const blockedByDependents = item.enabled && item.dependents.length > 0;
  return (
    <div
      className={cn(
        "space-y-3 rounded-xl border p-4 text-xs transition-all duration-300 ease-[cubic-bezier(.22,1,.36,1)] hover:-translate-y-0.5 hover:shadow-md",
        item.enabled ? "border-primary/35 bg-card/90 shadow-sm hover:border-primary/55" : "border-border bg-muted/20 hover:border-border/90 hover:bg-card/60",
        item.error && "border-destructive/40"
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-medium">{item.title || item.name}</span>
            {item.version && (
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">
                v{item.version}
              </span>
            )}
            <span
              className={cn(
                "rounded-full px-2 py-0.5 text-[10px] font-medium",
                item.enabled
                  ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                  : "bg-muted text-muted-foreground"
              )}
            >
              {item.enabled ? t("admin.plugins.on") : t("admin.plugins.off")}
            </span>
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">{item.name}</div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={item.enabled}
          aria-label={t(item.enabled ? "admin.plugins.disable" : "admin.plugins.enable", {
            name: item.title || item.name,
          })}
          disabled={busy || broken || blockedByDependents}
          title={
            blockedByDependents
              ? t("admin.plugins.hasDependents", { names: item.dependents.join(", ") })
              : undefined
          }
          onClick={onToggle}
          className={cn(
            "nya-switch relative inline-flex h-6 w-11 shrink-0 items-center rounded-full focus-ring disabled:cursor-not-allowed disabled:opacity-50",
            item.enabled ? "bg-primary" : "bg-muted-foreground/30"
          )}
        >
          {busy ? (
            <Loader2 className="mx-auto h-3.5 w-3.5 animate-spin text-white" />
          ) : (
            <span
              className={cn(
                "nya-switch-thumb inline-block h-5 rounded-full bg-white shadow-sm",
                item.enabled ? "translate-x-5" : "translate-x-0.5"
              )}
            />
          )}
        </button>
      </div>
      {item.description && <p className="leading-5 text-muted-foreground">{item.description}</p>}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px]">
        {item.plugin_types.length > 0 && (
          <>
            <dt className="text-muted-foreground">{t("admin.plugins.types")}</dt>
            <dd>{item.plugin_types.join(", ")}</dd>
          </>
        )}
        {item.permissions.length > 0 && (
          <>
            <dt className="text-muted-foreground">{t("admin.plugins.permissions")}</dt>
            <dd className="flex flex-wrap gap-1">
              {item.permissions.map((permission) => (
                <span key={permission} className="rounded border border-border px-1 font-mono text-[10px]">
                  {permission}
                </span>
              ))}
            </dd>
          </>
        )}
        {item.dependencies.length > 0 && (
          <>
            <dt className="text-muted-foreground">{t("admin.plugins.dependencies")}</dt>
            <dd className="font-mono">{item.dependencies.join(", ")}</dd>
          </>
        )}
        <dt className="text-muted-foreground">{t("admin.plugins.provides")}</dt>
        <dd>
          {t("admin.plugins.providesValue", { routes: item.routes, events: item.events.length })}
          {item.provides_sections.length > 0 &&
            ` · ${item.provides_sections.map((section) => t(`admin.sections.${section}`)).join(", ")}`}
        </dd>
        {!item.official && (
          <>
            <dt className="text-muted-foreground">{t("admin.plugins.source")}</dt>
            <dd className="truncate font-mono" title={item.source}>
              {item.source}
            </dd>
          </>
        )}
      </dl>
      {!item.official && (onReload || onUnload) && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/70 pt-2.5">
          {onReload && (
            <Button variant="outline" size="sm" className="h-7 gap-1 px-2.5 text-xs" disabled={busy} onClick={onReload}>
              <RotateCw className={cn("h-3 w-3", busy && "animate-spin")} />
              {t("admin.plugins.reload")}
            </Button>
          )}
          {onUnload && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
              disabled={busy || blockedByDependents}
              onClick={onUnload}
            >
              <Trash2 className="h-3 w-3" />
              {t("admin.plugins.unload")}
            </Button>
          )}
        </div>
      )}
      {item.error && (
        <div className="flex items-start gap-1.5 rounded-md bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="break-words">{item.error}</span>
        </div>
      )}
    </div>
  );
}
