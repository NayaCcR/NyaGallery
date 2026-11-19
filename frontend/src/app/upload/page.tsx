"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  CheckCircle2,
  ChevronDown,
  FilePlus2,
  FolderInput,
  Globe,
  ImageIcon,
  Link2,
  Loader2,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  UploadCloud,
  XCircle,
} from "lucide-react";
import { AdminImportQueue } from "@/components/admin/admin-import-queue";
import { UnifiedPlatformSource } from "@/components/upload/unified-platform-source";
import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import { Collapsible } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SelectMenu } from "@/components/ui/select-menu";
import { TagChipInput } from "@/components/ui/tag-chip-input";
import { usePlugins } from "@/hooks/use-plugins";
import { formatUploadBytes, useUploadQueue } from "@/hooks/upload/use-upload-queue";
import { canAccessAdminSection } from "@/lib/admin-sections";
import { ApiError, NyaApi } from "@/lib/api";
import { ThemeSlot } from "@/lib/theme-slots";
import {
  getCustomUploadSourceProviders,
  type UnifiedUploadTask,
  type UploadSourceId,
  type UploadSourceProvider,
} from "@/lib/upload-sources";
import { cn } from "@/lib/utils";

const ACCEPT = "image/*,.zip";
type DirectoryEntry = FileSystemEntry & { createReader: () => FileSystemDirectoryReader };
type FileEntry = FileSystemFileEntry;

const BUILTIN_UPLOAD_SOURCES: UploadSourceProvider[] = [
  { id: "local", labelKey: "pages.upload.localTab", icon: FilePlus2, order: 10, isAvailable: () => true },
  { id: "remote", labelKey: "pages.upload.remoteTab", icon: Globe, order: 20, isAvailable: () => true },
  {
    id: "platforms",
    labelKey: "pages.upload.platformsTab",
    icon: Link2,
    order: 30,
    isAvailable: ({ enabledPlatforms }) => Object.values(enabledPlatforms).some(Boolean),
  },
  {
    id: "migration",
    labelKey: "pages.upload.migrationTab",
    icon: FolderInput,
    order: 40,
    isAvailable: ({ isAdmin, migrationEnabled }) => isAdmin && migrationEnabled,
  },
];

export default function UploadPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { token, ready, me } = useAuth();
  const { isSectionAvailable, ready: pluginsReady } = usePlugins();
  const { t } = useI18n();
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [sourceTab, setSourceTab] = useState<UploadSourceId>("local");
  const [remoteUrls, setRemoteUrls] = useState("");
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [remoteFailures, setRemoteFailures] = useState<string[]>([]);
  const [unifiedTasks, setUnifiedTasks] = useState<UnifiedUploadTask[]>([]);
  const runningUnifiedRef = useRef(false);

  const isAdmin = Boolean(me?.permissions?.includes("admin"));
  const enabledPlatforms = useMemo(
    () => ({
      pixiv: pluginsReady && canAccessAdminSection(me?.role, "pixiv") && isSectionAvailable("pixiv"),
      misskey: pluginsReady && canAccessAdminSection(me?.role, "misskey") && isSectionAvailable("misskey"),
      x: pluginsReady && canAccessAdminSection(me?.role, "x") && isSectionAvailable("x"),
      fanbox: pluginsReady && canAccessAdminSection(me?.role, "fanbox") && isSectionAvailable("fanbox"),
    }),
    [isSectionAvailable, me?.role, pluginsReady]
  );
  const migrationEnabled = pluginsReady && isSectionAvailable("migration");

  const availableSources = useMemo(() => {
    const ctx = { isAdmin, enabledPlatforms, migrationEnabled };
    return [...BUILTIN_UPLOAD_SOURCES, ...getCustomUploadSourceProviders()]
      .filter((provider) => provider.isAvailable(ctx))
      .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  }, [enabledPlatforms, isAdmin, migrationEnabled]);

  useEffect(() => {
    const requested = searchParams?.get("source");
    if (requested && availableSources.some((item) => item.id === requested)) {
      setSourceTab(requested as UploadSourceId);
    }
  }, [availableSources, searchParams]);

  const executeUnifiedTasks = useCallback(async (batch: UnifiedUploadTask[]) => {
    if (batch.length === 0 || runningUnifiedRef.current) return;
    runningUnifiedRef.current = true;
    for (const task of batch) {
      setUnifiedTasks((current) =>
        current.map((item) => (item.id === task.id ? { ...item, status: "running", message: undefined } : item))
      );
      try {
        const result = await task.run();
        setUnifiedTasks((current) =>
          current.map((item) =>
            item.id === task.id
              ? { ...item, status: "success", message: result.message, assetKey: result.assetKey }
              : item
          )
        );
      } catch (err) {
        const message = err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err);
        setUnifiedTasks((current) =>
          current.map((item) => (item.id === task.id ? { ...item, status: "error", message } : item))
        );
      }
    }
    runningUnifiedRef.current = false;
  }, []);

  const enqueueUnifiedTasks = useCallback(
    (incoming: UnifiedUploadTask[]) => {
      if (incoming.length === 0) return;
      setUnifiedTasks((current) => [...incoming, ...current]);
      void executeUnifiedTasks(incoming);
    },
    [executeUnifiedTasks]
  );

  const retryUnifiedTask = useCallback(
    (task: UnifiedUploadTask) => {
      setUnifiedTasks((current) =>
        current.map((item) => (item.id === task.id ? { ...item, status: "queued", message: undefined } : item))
      );
      void executeUnifiedTasks([task]);
    },
    [executeUnifiedTasks]
  );

  const retryAllFailedUnified = useCallback(() => {
    const failed = unifiedTasks.filter((item) => item.status === "error");
    if (failed.length === 0) return;
    setUnifiedTasks((current) =>
      current.map((item) => (item.status === "error" ? { ...item, status: "queued", message: undefined } : item))
    );
    void executeUnifiedTasks(failed);
  }, [executeUnifiedTasks, unifiedTasks]);
  const {
    items,
    generateCache,
    setGenerateCache,
    defaultArtist,
    setDefaultArtist,
    defaultTags,
    setDefaultTags,
    tagAliasesText,
    setTagAliasesText,
    storageStrategy,
    setStorageStrategy,
    storageStrategies,
    chunkSizeMiB,
    setChunkSizeMiB,
    loadStorageStrategies,
    submitting,
    dragActive,
    setDragActive,
    stats,
    addFiles,
    updateItem,
    removeItem,
    clearAll,
    uploadAll,
  } = useUploadQueue({ onSuccess: toast.success, onError: toast.error });

  useEffect(() => {
    if (!ready || !token) return;
    void loadStorageStrategies();
  }, [loadStorageStrategies, ready, token]);

  useEffect(() => {
    if (!ready || !token) return;
    const handlePaste = (event: ClipboardEvent) => {
      const imageFiles = Array.from(event.clipboardData?.files ?? []).filter((file) =>
        file.type.startsWith("image/")
      );
      if (imageFiles.length > 0) {
        event.preventDefault();
        setSourceTab("local");
        addFiles(imageFiles);
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, [contenteditable='true']")) {
        return;
      }
      const text = event.clipboardData?.getData("text/plain") ?? "";
      const urls = text.split(/[\s,]+/).filter((value) => /^https?:\/\//i.test(value));
      if (urls.length > 0) {
        event.preventDefault();
        setSourceTab("remote");
        setRemoteUrls((current) => [current.trim(), ...urls].filter(Boolean).join("\n"));
      }
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [addFiles, ready, token]);

  async function addDroppedFiles(dataTransfer: DataTransfer) {
    const entries = Array.from(dataTransfer.items ?? [])
      .map((item) =>
        (item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }).webkitGetAsEntry?.()
      )
      .filter((entry): entry is FileSystemEntry => Boolean(entry));
    if (entries.length === 0) {
      if (dataTransfer.files.length > 0) addFiles(dataTransfer.files);
      return;
    }
    const files: File[] = [];
    for (const entry of entries) await collectDroppedEntry(entry, files);
    addFiles(files);
  }

  async function uploadRemoteUrls() {
    const urls = [...new Set(remoteUrls.split(/[\s,]+/).map((value) => value.trim()).filter(Boolean))];
    if (urls.length === 0) {
      toast.error(t("pages.upload.remoteUrlRequired"));
      return;
    }
    setRemoteBusy(true);
    setRemoteFailures([]);
    const tasks: UnifiedUploadTask[] = urls.map((url) => ({
      id: `remote:${url}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
      sourceId: "remote",
      sourceLabel: "URL",
      label: url,
      status: "queued",
      run: async () => {
        const result = await NyaApi.uploadRemote({
          url,
          artist_name: defaultArtist.trim(),
          canonical_tags: defaultTags,
          generate_cache: generateCache,
          storage_strategy: storageStrategy || undefined,
        });
        return { message: t("pages.upload.success"), assetKey: result.asset_key };
      },
    }));
    setRemoteUrls("");
    enqueueUnifiedTasks(tasks);
    setRemoteBusy(false);
  }

  const optionsSummary = useMemo(() => {
    const parts = [storageStrategy || t("common.defaultOption"), `${chunkSizeMiB} MiB`];
    if (defaultArtist.trim()) parts.push(defaultArtist.trim());
    if (defaultTags.length > 0) parts.push(`${defaultTags.length} tags`);
    return parts.join(" · ");
  }, [chunkSizeMiB, defaultArtist, defaultTags.length, storageStrategy, t]);

  if (ready && !token) {
    return (
      <div className="container max-w-md py-16 text-center">
        <h1 className="mb-2 text-lg font-semibold">{t("common.loginRequired")}</h1>
        <p className="text-sm text-muted-foreground">{t("pages.upload.loginDescription")}</p>
        <Button className="mt-4" onClick={() => router.push("/login")}>
          {t("auth.goLogin")}
        </Button>
      </div>
    );
  }

  return (
    <div className="container max-w-4xl py-8 pb-32">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-primary to-indigo-500 text-primary-foreground shadow-sm">
            <UploadCloud className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-xl font-semibold tracking-tight">{t("pages.upload.title")}</h1>
            <p className="text-xs text-muted-foreground">{t("pages.upload.description")}</p>
          </div>
        </div>
        <SegmentedControl
          ariaLabel={t("pages.upload.title")}
          value={sourceTab}
          onValueChange={setSourceTab}
          options={availableSources.map((provider) => {
            const Icon = provider.icon;
            const badgeCount =
              provider.id === "local"
                ? items.length
                : provider.id === "remote"
                  ? unifiedTasks.filter((task) => task.sourceId === "remote" && task.status !== "success").length
                  : provider.id === "platforms"
                    ? unifiedTasks.filter((task) => task.sourceId === "platforms" && task.status !== "success").length
                    : 0;
            return {
              value: provider.id,
              label: t(provider.labelKey),
              icon: <Icon className="h-3.5 w-3.5" />,
              badge:
                badgeCount > 0 ? (
                  <span className="rounded-full bg-primary/15 px-1.5 text-[10px] text-primary">
                    {badgeCount}
                  </span>
                ) : undefined,
            };
          })}
        />
      </div>

      {sourceTab === "local" ? (
        <div
          key="local-panel"
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            void addDroppedFiles(e.dataTransfer);
          }}
          className={cn(
            "animate-fade-up relative flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed p-8 text-center transition-all duration-200",
            dragActive
              ? "scale-[1.01] border-primary bg-primary/10 shadow-[0_0_28px_hsl(var(--primary)/0.2)]"
              : "border-border bg-card/85 hover:border-primary/40 hover:bg-muted/35"
          )}
        >
          <span
            className={cn(
              "grid h-12 w-12 place-items-center rounded-2xl bg-muted text-muted-foreground transition-transform duration-200",
              dragActive && "scale-110 bg-primary/15 text-primary"
            )}
          >
            <FilePlus2 className="h-6 w-6" />
          </span>
          <p className="text-sm">
            {t("pages.upload.dropText")}
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="ml-1 font-medium text-primary underline-offset-4 hover:underline"
            >
              {t("pages.upload.pickFiles")}
            </button>
          </p>
          <p className="text-xs text-muted-foreground">
            {t("pages.upload.dragHint")} · {t("pages.upload.pasteHint")}
          </p>
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPT}
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
      ) : sourceTab === "remote" ? (
        <div
          key="remote-panel"
          className="animate-fade-up space-y-3 rounded-2xl border border-border bg-card/90 p-5 shadow-sm"
        >
          <div>
            <Label htmlFor="remote_urls">{t("pages.upload.remoteUrls")}</Label>
            <p className="mt-1 text-xs text-muted-foreground">{t("pages.upload.remoteUrlsHint")}</p>
          </div>
          <textarea
            id="remote_urls"
            value={remoteUrls}
            onChange={(event) => setRemoteUrls(event.target.value)}
            rows={4}
            placeholder="https://example.com/image.jpg"
            className="w-full rounded-xl border border-input bg-background/80 px-3 py-2 text-sm outline-none transition-colors focus-ring"
            disabled={remoteBusy}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" onClick={uploadRemoteUrls} disabled={remoteBusy || !remoteUrls.trim()}>
              {remoteBusy && <Loader2 className="h-4 w-4 animate-spin" />}
              {t("pages.upload.remoteUpload")}
            </Button>
            {remoteFailures.length > 0 && (
              <span className="text-xs text-destructive">
                {t("pages.upload.remoteFailures", { count: remoteFailures.length })}
              </span>
            )}
          </div>
        </div>
      ) : sourceTab === "platforms" ? (
        <div key="platforms-panel" className="animate-fade-up">
          <UnifiedPlatformSource
            enabledPlatforms={enabledPlatforms}
            storageStrategy={storageStrategy}
            generateCache={generateCache}
            onEnqueue={enqueueUnifiedTasks}
          />
        </div>
      ) : sourceTab === "migration" ? (
        <div key="migration-panel" className="animate-fade-up">
          <AdminImportQueue />
        </div>
      ) : null}

      <ThemeSlot
        name="upload.sources"
        props={{ activeSourceId: sourceTab, onSelectSource: (id) => setSourceTab(id as UploadSourceId) }}
      />

      {unifiedTasks.length > 0 && (
        <section className="mt-5 space-y-2.5 rounded-xl border border-border/80 bg-card/85 p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-medium text-foreground">
              {t("pages.upload.unifiedQueueTitle", { count: unifiedTasks.length })}
            </div>
            <div className="flex items-center gap-2">
              {unifiedTasks.some((task) => task.status === "error") && (
                <Button type="button" size="sm" variant="outline" onClick={retryAllFailedUnified}>
                  <RotateCcw className="h-3.5 w-3.5" /> {t("pages.upload.retryFailedAll")}
                </Button>
              )}
              {unifiedTasks.some((task) => task.status === "success") && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setUnifiedTasks((current) => current.filter((task) => task.status !== "success"))}
                >
                  {t("pages.upload.clearCompleted")}
                </Button>
              )}
            </div>
          </div>
          <div className="max-h-72 divide-y divide-border overflow-auto rounded-lg border border-border">
            {unifiedTasks.map((task) => (
              <div key={task.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                {task.thumbnail ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={task.thumbnail}
                    alt={task.label}
                    className="h-9 w-9 shrink-0 rounded object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded bg-muted text-[10px] font-semibold text-muted-foreground">
                    {task.sourceLabel.slice(0, 4)}
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                      {task.sourceLabel}
                    </span>
                    <span className="truncate font-medium">{task.label}</span>
                  </div>
                  {(task.subtitle || task.message) && (
                    <div
                      className={cn(
                        "truncate text-[11px]",
                        task.status === "error" ? "text-destructive" : "text-muted-foreground"
                      )}
                    >
                      {task.message || task.subtitle}
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {task.status === "running" && <Loader2 className="h-4 w-4 animate-spin text-primary" />}
                  {task.status === "success" && <CheckCircle2 className="h-4 w-4 text-emerald-500" />}
                  {task.status === "error" && <XCircle className="h-4 w-4 text-destructive" />}
                  {task.assetKey && (
                    <Link
                      href={`/asset/${encodeURIComponent(task.assetKey)}`}
                      className="rounded border border-border px-2 py-0.5 text-[11px] text-primary hover:bg-muted"
                    >
                      {t("pages.upload.view")}
                    </Link>
                  )}
                  {task.status === "error" && (
                    <Button type="button" size="sm" variant="outline" onClick={() => retryUnifiedTask(task)}>
                      <RotateCcw className="h-3 w-3" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="mt-4">
        <Collapsible
          title={t("pages.upload.optionsTitle")}
          subtitle={optionsSummary}
          icon={<SlidersHorizontal className="h-4 w-4" />}
          contentClassName="grid gap-4 sm:grid-cols-3"
        >
          <div className="space-y-1.5">
            <Label htmlFor="chunk_size">{t("pages.upload.chunkSize", { size: chunkSizeMiB })}</Label>
            <input
              id="chunk_size"
              type="range"
              min={1}
              max={32}
              step={1}
              value={chunkSizeMiB}
              onChange={(event) => setChunkSizeMiB(Number(event.target.value))}
              className="h-9 w-full accent-[hsl(var(--primary))]"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="storage_strategy">{t("pages.upload.storageStrategy")}</Label>
            <SelectMenu
              ariaLabel={t("pages.upload.storageStrategy")}
              value={storageStrategy}
              onValueChange={setStorageStrategy}
              align="start"
              fullWidth
              options={storageStrategies.map((strategy) => ({
                value: strategy.name,
                label: `${strategy.name}${strategy.is_default ? ` (${t("common.defaultOption")})` : ""} · ${strategy.type}`,
              }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="default_artist">{t("pages.upload.defaultArtist")}</Label>
            <Input
              id="default_artist"
              value={defaultArtist}
              onChange={(e) => setDefaultArtist(e.target.value)}
              placeholder={t("pages.upload.defaultArtistPlaceholder")}
            />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label>{t("pages.upload.defaultTags")}</Label>
            <TagChipInput
              tags={defaultTags}
              onChange={setDefaultTags}
              placeholder={t("pages.upload.defaultTagsPlaceholder")}
            />
          </div>
          <label className="flex items-end gap-2 pb-2 text-sm">
            <input
              type="checkbox"
              checked={generateCache}
              onChange={(e) => setGenerateCache(e.target.checked)}
              className="h-4 w-4 rounded border-border accent-[hsl(var(--primary))]"
            />
            {t("pages.upload.generateCache")}
          </label>
          <div className="space-y-1.5 sm:col-span-3">
            <Label htmlFor="tag_aliases">{t("pages.upload.tagAliases")}</Label>
            <textarea
              id="tag_aliases"
              value={tagAliasesText}
              onChange={(e) => setTagAliasesText(e.target.value)}
              rows={2}
              placeholder={t("pages.upload.tagAliasesPlaceholder")}
              className="w-full rounded-lg border border-input bg-background/80 px-3 py-2 font-mono text-xs outline-none focus-ring"
            />
          </div>
        </Collapsible>
      </div>

      {sourceTab === "local" && (
        <div className="mt-5 space-y-2.5">
          {items.length === 0 && (
            <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
              {t("pages.upload.empty")}
            </div>
          )}
          {items.map((item, idx) => (
            <details
              key={item.id}
              className={cn(
                "group rounded-xl border bg-card/90 transition-colors duration-200",
                item.status === "done" && "border-emerald-500/35",
                item.status === "error" && "border-destructive/45",
                item.status === "uploading" && "border-primary/40"
              )}
            >
              <summary className="flex cursor-pointer list-none items-center gap-3 p-3 transition-colors hover:bg-muted/35 marker:hidden [&::-webkit-details-marker]:hidden">
                <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-border bg-muted">
                  {item.preview ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.preview} alt="" loading="lazy" className="h-full w-full object-cover" />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                      <ImageIcon className="h-5 w-5" />
                    </div>
                  )}
                  <span className="absolute left-1 top-1 rounded bg-background/85 px-1 text-[10px] font-medium">
                    {idx + 1}
                  </span>
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate font-medium" title={item.file.name}>
                      {item.file.name}
                    </span>
                    <span className="shrink-0 text-muted-foreground">
                      {formatUploadBytes(item.file.size)}
                    </span>
                  </div>
                  {item.status === "uploading" && typeof item.progress === "number" && (
                    <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-primary transition-[width] duration-200 ease-out"
                        style={{ width: `${item.progress}%` }}
                      />
                    </div>
                  )}
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    {item.status === "done" && (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                    )}
                    {item.status === "error" && (
                      <XCircle className="h-3.5 w-3.5 shrink-0 text-destructive" />
                    )}
                    {item.status === "uploading" && (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
                    )}
                    <span
                      className={cn(
                        item.status === "done" && "text-emerald-600 dark:text-emerald-400",
                        item.status === "error" && "text-destructive"
                      )}
                    >
                      {t(`pages.upload.${item.status}`)}
                    </span>
                    {item.message && <span className="truncate">{item.message}</span>}
                  </div>
                </div>
                <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-180" />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="shrink-0"
                  onClick={(event) => {
                    event.preventDefault();
                    removeItem(item.id);
                  }}
                  disabled={item.status === "uploading"}
                  aria-label={t("pages.upload.clear")}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </summary>
              <div className="grid gap-2 border-t border-border p-3 sm:grid-cols-3">
                {item.message && (
                  <p
                    className={cn(
                      "text-[11px] sm:col-span-3",
                      item.status === "error" && "text-destructive",
                      item.status === "done" && "text-emerald-600 dark:text-emerald-400"
                    )}
                  >
                    {item.message}
                    {item.status === "done" && item.assetKey && (
                      <a
                        href={`/asset/${encodeURIComponent(item.assetKey)}`}
                        className="ml-2 underline hover:text-primary"
                      >
                        {t("pages.upload.view")}
                      </a>
                    )}
                  </p>
                )}
                <div>
                  <Label className="text-[11px]">{t("pages.upload.titleField")}</Label>
                  <Input
                    value={item.title}
                    onChange={(e) => updateItem(item.id, { title: e.target.value })}
                    className="h-8"
                    disabled={item.status === "uploading"}
                  />
                </div>
                <div>
                  <Label className="text-[11px]">{t("pages.upload.defaultArtist")}</Label>
                  <Input
                    value={item.artist}
                    onChange={(e) => updateItem(item.id, { artist: e.target.value })}
                    placeholder={defaultArtist || t("pages.upload.defaultArtistPlaceholder")}
                    className="h-8"
                    disabled={item.status === "uploading"}
                  />
                </div>
                <div>
                  <Label className="text-[11px]">Source ID</Label>
                  <Input
                    value={item.sourceId}
                    onChange={(e) => updateItem(item.id, { sourceId: e.target.value })}
                    placeholder={t("pages.upload.sourceIdPlaceholder")}
                    className="h-8"
                    disabled={item.status === "uploading"}
                  />
                </div>
                <div className="sm:col-span-3">
                  <Label className="text-[11px]">{t("pages.upload.tags")}</Label>
                  <TagChipInput
                    tags={item.tags}
                    onChange={(tags) => updateItem(item.id, { tags })}
                    placeholder={t("pages.upload.tagsPlaceholder")}
                    disabled={item.status === "uploading"}
                    small
                  />
                </div>
                <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3 text-xs sm:col-span-3">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={item.flipHorizontal}
                      disabled={item.status === "uploading"}
                      onChange={(event) => updateItem(item.id, { flipHorizontal: event.target.checked })}
                    />
                    {t("pages.upload.flipHorizontal")}
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={item.flipVertical}
                      disabled={item.status === "uploading"}
                      onChange={(event) => updateItem(item.id, { flipVertical: event.target.checked })}
                    />
                    {t("pages.upload.flipVertical")}
                  </label>
                  <SelectMenu
                    ariaLabel={t("pages.upload.duplicateStrategy")}
                    value={item.duplicateStrategy}
                    disabled={item.status === "uploading"}
                    size="sm"
                    align="start"
                    onValueChange={(next) =>
                      updateItem(item.id, {
                        duplicateStrategy: next as "skip" | "overwrite" | "keep",
                      })
                    }
                    options={[
                      { value: "keep", label: t("pages.upload.duplicateKeep") },
                      { value: "skip", label: t("pages.upload.duplicateSkip") },
                      { value: "overwrite", label: t("pages.upload.duplicateOverwrite") },
                    ]}
                  />
                  <SelectMenu
                    ariaLabel={t("pages.upload.exifPolicy")}
                    value={item.exifPolicy}
                    disabled={item.status === "uploading"}
                    size="sm"
                    align="start"
                    onValueChange={(next) =>
                      updateItem(item.id, { exifPolicy: next as "keep" | "strip" })
                    }
                    options={[
                      { value: "keep", label: t("pages.upload.exifKeep") },
                      { value: "strip", label: t("pages.upload.exifStrip") },
                    ]}
                  />
                </div>
              </div>
            </details>
          ))}
        </div>
      )}

      {sourceTab === "local" && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border/80 bg-background/85 backdrop-blur-xl">
          <div className="container flex flex-wrap items-center gap-3 py-3">
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <span>
                {t("common.all")} <span className="font-medium text-foreground">{stats.total}</span> ·{" "}
                {formatUploadBytes(stats.bytes)}
              </span>
              {stats.pending > 0 && (
                <span>
                  {t("pages.upload.pending")} {stats.pending}
                </span>
              )}
              {stats.done > 0 && (
                <span className="text-emerald-600 dark:text-emerald-400">
                  {t("pages.upload.done")} {stats.done}
                </span>
              )}
              {stats.errored > 0 && (
                <span className="text-destructive">
                  {t("pages.upload.error")} {stats.errored}
                </span>
              )}
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => inputRef.current?.click()}
                disabled={submitting}
              >
                <FilePlus2 className="h-4 w-4" /> {t("pages.upload.addMore")}
              </Button>
              {stats.done > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => clearAll("done")}
                  disabled={submitting}
                >
                  {t("pages.upload.clearDone")}
                </Button>
              )}
              {items.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => clearAll("all")}
                  disabled={submitting}
                >
                  <Trash2 className="h-4 w-4" /> {t("pages.upload.clear")}
                </Button>
              )}
              <Button onClick={uploadAll} disabled={submitting || stats.pending + stats.errored === 0}>
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" /> {t("pages.upload.uploading")}
                  </>
                ) : (
                  <>
                    <UploadCloud className="h-4 w-4" />
                    {t("pages.upload.start")}
                    {stats.pending + stats.errored > 0 && (
                      <span className="ml-1 rounded-full bg-primary-foreground/20 px-1.5 text-[11px]">
                        {stats.pending + stats.errored}
                      </span>
                    )}
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

async function collectDroppedEntry(entry: FileSystemEntry, files: File[]): Promise<void> {
  if (entry.isFile) {
    await new Promise<void>((resolve) =>
      (entry as FileEntry).file(
        (file) => {
          files.push(file);
          resolve();
        },
        () => resolve()
      )
    );
    return;
  }
  const reader = (entry as DirectoryEntry).createReader();
  while (true) {
    const batch = await new Promise<FileSystemEntry[]>((resolve) =>
      reader.readEntries(resolve, () => resolve([]))
    );
    if (batch.length === 0) break;
    for (const child of batch) await collectDroppedEntry(child, files);
  }
}
