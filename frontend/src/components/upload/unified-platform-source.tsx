"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { AlertTriangle, Eye, Loader2, Play, Settings2, Wand2 } from "lucide-react";
import { useI18n } from "@/components/providers/locale-provider";
import { Button } from "@/components/ui/button";
import { getAdminSectionHref, type AdminSection } from "@/lib/admin-sections";
import { NyaApi } from "@/lib/api";
import type { UnifiedUploadTask } from "@/lib/upload-sources";
import type { PixivPreviewItem, SyncResolveResponse, SyncTarget } from "@/lib/types";
import { cn } from "@/lib/utils";

const PLATFORM_SECTION: Record<string, AdminSection> = {
  pixiv: "pixiv",
  x: "x",
  fanbox: "fanbox",
  misskey: "misskey",
};

function isActionable(target: SyncTarget): boolean {
  return target.platform !== "unknown" && target.kind !== "invalid" && target.kind !== "short_link" && target.kind !== "note" && Boolean(target.value);
}

/** Platform link resolver & Pixiv previewer that pushes selected targets into `/upload`'s unified queue. */
export function UnifiedPlatformSource({
  enabledPlatforms,
  storageStrategy,
  generateCache,
  onEnqueue,
}: {
  enabledPlatforms: Record<string, boolean>;
  storageStrategy: string;
  generateCache: boolean;
  onEnqueue: (tasks: UnifiedUploadTask[]) => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState("");
  const [resolved, setResolved] = useState<SyncResolveResponse | null>(null);
  const [resolving, setResolving] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [previews, setPreviews] = useState<Record<string, PixivPreviewItem>>({});
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const items = useMemo(() => resolved?.items ?? [], [resolved]);
  const actionable = useMemo(
    () => items.map((item, index) => ({ item, index })).filter(({ item }) => isActionable(item) && enabledPlatforms[item.platform]),
    [items, enabledPlatforms]
  );
  const pixivArtworks = actionable.filter(({ item }) => item.platform === "pixiv" && item.kind === "artwork");

  async function resolve() {
    setResolving(true);
    setError(null);
    try {
      const result = await NyaApi.resolveSyncTargets(text);
      setResolved(result);
      setPreviews({});
      setSelected(
        new Set(
          result.items
            .map((item, index) => ({ item, index }))
            .filter(({ item }) => isActionable(item) && enabledPlatforms[item.platform])
            .map(({ index }) => index)
        )
      );
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    } finally {
      setResolving(false);
    }
  }

  async function previewPixiv() {
    const pids = pixivArtworks.map(({ item }) => item.value).slice(0, 30);
    if (pids.length === 0) return;
    setPreviewing(true);
    setError(null);
    try {
      const result = await NyaApi.previewPixiv(pids, { auth_mode: "public", dry_run: true });
      setPreviews(Object.fromEntries(result.items.map((entry) => [entry.pixiv_id, entry])));
      setSelected((current) => {
        const next = new Set(current);
        for (const { item, index } of pixivArtworks) {
          if (result.items.find((entry) => entry.pixiv_id === item.value)?.already_archived) {
            next.delete(index);
          }
        }
        return next;
      });
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    } finally {
      setPreviewing(false);
    }
  }

  function makeTask(target: SyncTarget): UnifiedUploadTask {
    const preview = target.platform === "pixiv" ? previews[target.value] : undefined;
    const describe = (response: {
      status?: string;
      sync_job_id?: string | null;
      sync?: unknown[];
      jobs?: unknown[];
    }) =>
      response.status === "queued"
        ? t("admin.page.queued", { id: response.sync_job_id ?? "queued" })
        : t("admin.page.syncDone", { files: response.sync?.length ?? 0, jobs: response.jobs?.length ?? 0 });

    return {
      id: `platform:${target.platform}:${target.kind}:${target.value}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
      sourceId: "platforms",
      sourceLabel: target.platform.toUpperCase(),
      label: preview?.title || target.value || target.input,
      subtitle: `${target.platform} · ${target.kind}${preview?.artist_name ? ` · ${preview.artist_name}` : ""}`,
      thumbnail: preview?.thumbnail_url ?? null,
      status: "queued",
      run: async () => {
        const common = {
          storage_strategy: storageStrategy || undefined,
          generate_cache: generateCache,
          rebuild_db: true,
        };
        if (target.platform === "pixiv") {
          const resp =
            target.kind === "user"
              ? await NyaApi.syncPixivUser(target.value, { ...common, auth_mode: "public", public_first: true })
              : await NyaApi.syncPixivPid(target.value, { ...common, auth_mode: "public", public_first: true });
          return { message: describe(resp) };
        }
        if (target.platform === "x") {
          const resp =
            target.kind === "user"
              ? await NyaApi.syncXUser(target.value, common)
              : await NyaApi.syncXPosts([target.value], common);
          return { message: describe(resp) };
        }
        if (target.platform === "fanbox") {
          const resp =
            target.kind === "creator"
              ? await NyaApi.syncFanboxCreator(target.value, common)
              : await NyaApi.syncFanboxPosts([target.value], common);
          return { message: describe(resp) };
        }
        if (target.platform === "misskey" && target.kind === "user") {
          const resp = await NyaApi.syncMisskeyUser(target.value, {
            ...common,
            host: target.host || undefined,
          });
          return { message: describe(resp) };
        }
        throw new Error(t("admin.syncCenter.unsupportedKind"));
      },
    };
  }

  function enqueueSelected() {
    const chosen = actionable.filter(({ index }) => selected.has(index)).map(({ item }) => makeTask(item));
    if (chosen.length === 0) return;
    onEnqueue(chosen);
  }

  const toggle = (index: number) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });

  return (
    <section className="space-y-4 rounded-xl border border-border/80 bg-card/80 p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium">{t("pages.upload.platformsTitle")}</h2>
          <p className="mt-1 text-xs text-muted-foreground">{t("pages.upload.platformsHint")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {(["pixiv", "x", "fanbox", "misskey"] as const).map((platform) =>
            enabledPlatforms[platform] ? (
              <Link
                key={platform}
                href={getAdminSectionHref(PLATFORM_SECTION[platform])}
                className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
              >
                <Settings2 className="h-3 w-3" />
                {t(`admin.sections.${platform}`)}
              </Link>
            ) : null
          )}
        </div>
      </div>

      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={t("admin.syncCenter.inputPlaceholder")}
        className="flex min-h-[120px] w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-xs focus-ring"
      />

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" disabled={resolving || !text.trim()} onClick={() => void resolve()}>
          {resolving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
          {t("admin.syncCenter.resolve")}
        </Button>
        {pixivArtworks.length > 0 && (
          <Button type="button" variant="outline" size="sm" disabled={previewing} onClick={() => void previewPixiv()}>
            {previewing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}
            {t("admin.syncCenter.previewPixiv", { count: Math.min(pixivArtworks.length, 30) })}
          </Button>
        )}
        <Button type="button" size="sm" disabled={selected.size === 0} onClick={enqueueSelected}>
          <Play className="h-4 w-4" />
          {t("pages.upload.enqueuePlatforms", { count: selected.size })}
        </Button>
      </div>

      {error && (
        <p className="flex items-center gap-1.5 text-xs text-destructive">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          {error}
        </p>
      )}

      {items.length > 0 && (
        <div className="max-h-72 divide-y divide-border overflow-auto rounded-lg border border-border">
          {items.map((item, index) => {
            const canRun = isActionable(item) && Boolean(enabledPlatforms[item.platform]);
            const preview = item.platform === "pixiv" ? previews[item.value] : undefined;
            return (
              <label
                key={`${item.input}-${index}`}
                className={cn(
                  "flex cursor-pointer items-center gap-3 px-3 py-2 text-xs transition-colors hover:bg-muted/35",
                  !canRun && "cursor-not-allowed opacity-55"
                )}
              >
                <input
                  type="checkbox"
                  checked={selected.has(index)}
                  disabled={!canRun}
                  onChange={() => toggle(index)}
                  className="h-4 w-4 accent-primary"
                />
                {preview?.thumbnail_url && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={preview.thumbnail_url}
                    alt={preview.title || item.value}
                    className="h-10 w-10 shrink-0 rounded object-cover"
                    referrerPolicy="no-referrer"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium uppercase text-primary">
                      {item.platform}
                    </span>
                    <span className="text-[11px] text-muted-foreground">{item.kind}</span>
                    <span className="truncate font-medium text-foreground">{preview?.title || item.value || item.input}</span>
                    {preview?.already_archived && (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        {t("admin.syncCenter.alreadyArchived")}
                      </span>
                    )}
                  </div>
                  {item.error && <div className="truncate text-[11px] text-destructive">{item.error}</div>}
                </div>
              </label>
            );
          })}
        </div>
      )}
    </section>
  );
}
