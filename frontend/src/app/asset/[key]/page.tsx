"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Link2,
  Maximize2,
  Share2,
  SlidersHorizontal,
  Tags as TagsIcon,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useAsset, useAssetSiblings, useSiteConfig } from "@/lib/hooks";
import { ApiError, downloadOriginalAsset, fileUrl, NyaApi, readToken } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Collapsible } from "@/components/ui/collapsible";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SelectMenu } from "@/components/ui/select-menu";
import { Spinner } from "@/components/ui/spinner";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { ImageLightbox } from "@/components/gallery/image-lightbox";
import { useAuth } from "@/components/providers/auth-provider";
import { useToast } from "@/components/providers/toast-provider";
import { cn, formatDateTime, isAnimatedGifMedia, isHiddenTag, isVideoMedia, sourceTagLabel, sourceTagQuery, sourceTagSecondaryLabel, tagCategory, tagLabel } from "@/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import type { Asset } from "@/lib/types";
import { useI18n } from "@/components/providers/locale-provider";
import { useContentPreferences } from "@/components/providers/content-preferences-provider";
import { ThemeSlot } from "@/lib/theme-slots";

export default function AssetDetailPage() {
  const params = useParams<{ key: string }>();
  const router = useRouter();
  const assetKey = decodeURIComponent(params?.key ?? "");
  const { data: asset, isPending, error, refetch } = useAsset(assetKey);
  const { data: siblingsData } = useAssetSiblings(assetKey);
  const { data: siteConfig } = useSiteConfig();
  const { token, me } = useAuth();
  const toast = useToast();
  const { locale, t } = useI18n();
  const { fitMode, setFitMode } = useContentPreferences();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draftTags, setDraftTags] = useState("");
  const [saving, setSaving] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [transcoding, setTranscoding] = useState(false);
  const [targetFormat, setTargetFormat] = useState<"auto" | "avif" | "webp">("auto");
  const [deleting, setDeleting] = useState(false);
  const [visibility, setVisibility] = useState<"public" | "private">("private");
  const [visibilityByAsset, setVisibilityByAsset] = useState<Record<string, "public" | "private">>({});
  const [visibilityBusy, setVisibilityBusy] = useState(false);
  const [shareLink, setShareLink] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [sharePassword, setSharePassword] = useState("");
  const [shareExpiresAt, setShareExpiresAt] = useState("");
  const [shareLinks, setShareLinks] = useState<Array<{ id: number; token_prefix: string; is_public: boolean; expires_at: string | null; revoked_at: string | null; access_count: number }>>([]);
  const [shareGroups, setShareGroups] = useState<Array<{ id: number; name: string }>>([]);
  const [assetGroupBindings, setAssetGroupBindings] = useState<Array<{ group_id: string; group_name: string; permission: "view" | "edit" | "upload" }>>([]);
  const [selectedShareGroup, setSelectedShareGroup] = useState("");
  const [shareGroupPermission, setShareGroupPermission] = useState<"view" | "edit" | "upload">("view");
  const [shortLinks, setShortLinks] = useState<Array<{ id: number; slug: string; expires_at: string | null; revoked_at: string | null }>>([]);
  const [shortSlug, setShortSlug] = useState("");
  const [shortExpiresAt, setShortExpiresAt] = useState("");
  const [creatingShortLink, setCreatingShortLink] = useState(false);
  const [activeAssetKey, setActiveAssetKey] = useState(assetKey);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  const canDeleteRequest = me?.permissions.includes("delete_request") ?? false;
  const canDelete = me?.permissions.includes("delete") ?? false;
  const canTranscode = Boolean(me?.permissions.includes("admin") || (me?.user_id && asset?.uploader_user_id === me.user_id));
  const pages = useMemo(
    () => siblingsData?.items?.length ? siblingsData.items : asset ? [asset] : [],
    [asset, siblingsData?.items]
  );
  const hasMultiplePages = pages.length > 1;
  const activeAsset = pages.find((page) => page.asset_key === activeAssetKey) ?? asset;
  const activePageIndex = Math.max(0, pages.findIndex((page) => page.asset_key === activeAsset?.asset_key));
  const visibleTags = useMemo(
    () => (asset?.tags ?? []).filter((tag) => !isHiddenTag(tag)),
    [asset?.tags]
  );
  const tagDetails = useMemo(
    () => new Map((asset?.tag_details ?? []).map((tag) => [tag.name, tag])),
    [asset?.tag_details]
  );

  useEffect(() => {
    if (!pages.length) return;
    const hashKey = decodeURIComponent(window.location.hash.replace(/^#/, ""));
    const initialKey = pages.some((page) => page.asset_key === hashKey)
      ? hashKey
      : pages.some((page) => page.asset_key === assetKey)
        ? assetKey
        : pages[0].asset_key;
    setActiveAssetKey(initialKey);
  }, [assetKey, pages]);

  useEffect(() => {
    if (!pages.length || !me?.user_id) return;
    const ownedPages = pages.filter((page) => page.uploader_user_id === me.user_id);
    if (!ownedPages.length) return;
    void Promise.all(ownedPages.map(async (page) => [page.asset_key, (await NyaApi.assetVisibility(page.asset_key)).visibility] as const))
      .then((entries) => {
        const next = Object.fromEntries(entries);
        setVisibilityByAsset(next);
        const current = activeAsset ? next[activeAsset.asset_key] : undefined;
        if (current) setVisibility(current);
      })
      .catch(() => undefined);
  }, [pages, me?.user_id, activeAsset?.asset_key]);

  useEffect(() => {
    if (!asset || !canTranscode) return;
    void NyaApi.assetShareLinks(asset.asset_key).then((response) => setShareLinks(response.items)).catch(() => undefined);
    void NyaApi.assetShortLinks(asset.asset_key).then((response) => setShortLinks(response.items)).catch(() => undefined);
    void NyaApi.myShareGroups().then((response) => setShareGroups(response.items)).catch(() => undefined);
    void NyaApi.assetGroupBindings(asset.asset_key).then((response) => setAssetGroupBindings(response.items)).catch(() => undefined);
  }, [asset, canTranscode]);

  useEffect(() => {
    if (!hasMultiplePages) return;
    const elements = pages
      .map((page) => document.getElementById(page.asset_key))
      .filter((element): element is HTMLElement => element !== null);
    if (!elements.length) return;

    let frame = 0;
    const updateActivePage = () => {
      frame = 0;
      const anchorY = window.innerHeight * 0.35;
      let fallback: { id: string; distance: number } | null = null;
      for (const element of elements) {
        const rect = element.getBoundingClientRect();
        if (rect.top <= anchorY && rect.bottom >= anchorY) {
          setActiveAssetKey(element.id);
          return;
        }
        const distance = rect.top > anchorY ? rect.top - anchorY : anchorY - rect.bottom;
        if (fallback === null || distance < fallback.distance) {
          fallback = { id: element.id, distance };
        }
      }
      if (fallback) setActiveAssetKey(fallback.id);
    };
    const scheduleUpdate = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(updateActivePage);
    };
    const resizeObserver = new ResizeObserver(scheduleUpdate);
    elements.forEach((element) => resizeObserver.observe(element));
    window.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate);
    scheduleUpdate();
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      window.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
    };
  }, [hasMultiplePages, pages]);

  if (isPending) {
    return (
      <div className="container grid gap-6 py-6 lg:grid-cols-[1fr_360px]">
        <Skeleton className="aspect-[3/4] w-full" />
        <div className="space-y-3">
          <Skeleton className="h-7 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-32 w-full" />
        </div>
      </div>
    );
  }

  if (error || !asset) {
    return (
      <div className="container flex flex-col items-center gap-4 py-20 text-center">
        <p className="text-sm text-destructive">{error?.message ?? t("common.notFound")}</p>
        <Button onClick={() => router.back()} variant="outline" size="sm">
          {t("common.back")}
        </Button>
      </div>
    );
  }

  function startEdit() {
    setDraftTags((asset!.canonical_tags ?? []).join(" "));
    setEditing(true);
  }

  async function saveTags() {
    if (!asset) return;
    setSaving(true);
    try {
      const next = draftTags.split(/\s+/).filter(Boolean);
      const updated = await NyaApi.updateAssetTags(asset.asset_key, next);
      qc.setQueryData(["asset", asset.asset_key], updated);
      qc.invalidateQueries({ queryKey: ["search"] });
      toast.success(t("common.saved"));
      setEditing(false);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t("pages.asset.saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function setVisibilityForPages(target: "public" | "private", targets: Asset[]) {
    if (!me?.user_id || targets.some((page) => page.uploader_user_id !== me.user_id)) return;
    setVisibilityBusy(true);
    try {
      await Promise.all(targets.map((page) => NyaApi.updateAssetVisibility(page.asset_key, target)));
      setVisibilityByAsset((current) => ({ ...current, ...Object.fromEntries(targets.map((page) => [page.asset_key, target])) }));
      setVisibility(target);
      toast.success(t(target === "public" ? "pages.asset.visibilityPublic" : "pages.asset.visibilityPrivate"));
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setVisibilityBusy(false);
    }
  }

  async function toggleVisibility() {
    if (!activeAsset) return;
    await setVisibilityForPages(visibility === "public" ? "private" : "public", [activeAsset]);
  }

  async function toggleAllPagesVisibility() {
    const ownedPages = pages.filter((page) => page.uploader_user_id === me?.user_id);
    if (!ownedPages.length) return;
    const shouldMakePublic = ownedPages.some((page) => visibilityByAsset[page.asset_key] !== "public");
    await setVisibilityForPages(shouldMakePublic ? "public" : "private", ownedPages);
  }

  async function downloadOriginal() {
    if (!activeAsset) return;
    setDownloading(true);
    try {
      await downloadOriginalAsset(activeAsset);
    } catch (e: unknown) {
      toast.error(e instanceof ApiError && e.status === 401
        ? t("pages.asset.downloadLoginRequired")
        : e instanceof Error ? e.message : t("pages.asset.downloadFailed"));
    } finally {
      setDownloading(false);
    }
  }

  async function bindSelectedShareGroup() {
    if (!asset || !selectedShareGroup) return;
    try {
      await NyaApi.bindAssetGroup(asset.asset_key, Number(selectedShareGroup), shareGroupPermission);
      const response = await NyaApi.assetGroupBindings(asset.asset_key);
      setAssetGroupBindings(response.items);
      toast.success(t("pages.asset.shareGroupBound"));
    } catch (e: unknown) { toast.error(e instanceof Error ? e.message : String(e)); }
  }

  async function unbindShareGroup(groupId: string) {
    if (!asset) return;
    try {
      await NyaApi.unbindAssetGroup(asset.asset_key, Number(groupId));
      setAssetGroupBindings((current) => current.filter((binding) => binding.group_id !== groupId));
      toast.success(t("pages.asset.shareGroupUnbound"));
    } catch (e: unknown) { toast.error(e instanceof Error ? e.message : String(e)); }
  }

  async function revokeShareLink(linkId: number) {
    try {
      await NyaApi.revokeShareLink(linkId);
      setShareLinks((current) => current.map((link) => link.id === linkId ? { ...link, revoked_at: new Date().toISOString() } : link));
      toast.success(t("pages.asset.shareRevoked"));
    } catch (e: unknown) { toast.error(e instanceof Error ? e.message : String(e)); }
  }

  async function createShortLink() {
    if (!asset) return;
    setCreatingShortLink(true);
    try {
      const result = await NyaApi.createShortLink(asset.asset_key, { slug: shortSlug.trim() || undefined, expires_at: shortExpiresAt ? new Date(shortExpiresAt).toISOString() : undefined });
      setShortLinks((current) => [{ id: result.id, slug: result.slug, expires_at: result.expires_at, revoked_at: null }, ...current]);
      setShortSlug("");
      setShortExpiresAt("");
      await navigator.clipboard?.writeText(result.url);
      toast.success(t("pages.asset.shortLinkCreated"));
    } catch (e: unknown) { toast.error(e instanceof Error ? e.message : String(e)); }
    finally { setCreatingShortLink(false); }
  }

  async function revokeShortLink(linkId: number) {
    try {
      await NyaApi.revokeShortLink(linkId);
      setShortLinks((current) => current.map((link) => link.id === linkId ? { ...link, revoked_at: new Date().toISOString() } : link));
      toast.success(t("pages.asset.shortLinkRevoked"));
    } catch (e: unknown) { toast.error(e instanceof Error ? e.message : String(e)); }
  }

  async function createPublicShareLink() {
    if (!asset || !me?.user_id) return;
    if (sharePassword && sharePassword.length < 8) {
      toast.error(t("pages.asset.sharePasswordMinLength"));
      return;
    }
    setSharing(true);
    try {
      const result = await NyaApi.createShareLink(asset.asset_key, { is_public: true, password: sharePassword || undefined, expires_at: shareExpiresAt ? new Date(shareExpiresAt).toISOString() : undefined });
      const url = `${window.location.origin}/share/${result.token}`;
      setShareLink(url);
      setSharePassword("");
      setShareExpiresAt("");
      try {
        const links = await NyaApi.assetShareLinks(asset.asset_key);
        setShareLinks(links.items);
      } catch {
        // The link was created successfully even if the management list cannot refresh.
      }
      await navigator.clipboard?.writeText(url);
      toast.success(t("pages.asset.shareCreated"));
    } catch (e: unknown) { toast.error(e instanceof Error ? e.message : String(e)); }
    finally { setSharing(false); }
  }

  async function startTranscode() {
    if (!asset || !canTranscode) return;
    setTranscoding(true);
    try {
      const result = await NyaApi.startTranscode(asset.asset_key, targetFormat);
      toast.success(result.status === "already_running" ? t("pages.asset.transcodeAlreadyRunning") : t("pages.asset.transcodeQueued"));
      await refetch();
      qc.invalidateQueries({ queryKey: ["asset", asset.asset_key] });
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t("pages.asset.transcodeFailed"));
    } finally {
      setTranscoding(false);
    }
  }

  async function requestDelete() {
    if (!asset) return;
    if (!confirm(t("pages.asset.deleteConfirm"))) return;
    setDeleting(true);
    try {
      const updated = await NyaApi.deleteAsset(asset.asset_key);
      qc.setQueryData(["asset", asset.asset_key], updated);
      qc.invalidateQueries({ queryKey: ["search"] });
      toast.success(t("pages.asset.deleteQueued"));
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t("pages.asset.deleteFailed"));
    } finally {
      setDeleting(false);
    }
  }

  async function purgeAsset() {
    if (!asset) return;
    if (!confirm(t("pages.asset.purgeConfirm"))) return;
    setDeleting(true);
    try {
      await NyaApi.cleanupAsset(asset.asset_key);
      qc.invalidateQueries({ queryKey: ["search"] });
      toast.success(t("pages.asset.purgeDone"));
      router.push("/");
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t("pages.asset.purgeFailed"));
    } finally {
      setDeleting(false);
    }
  }

  const artistUrl = artistHomeUrl(asset);
  const artworkUrl = artworkHomeUrl(asset);
  const activeShareCount =
    shareLinks.filter((link) => !link.revoked_at).length +
    shortLinks.filter((link) => !link.revoked_at).length +
    assetGroupBindings.length;

  return (
    <div className="container grid gap-6 py-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div>
        <div className="mb-3 flex items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={() => router.back()}>
            <ArrowLeft className="h-4 w-4" /> {t("common.back")}
          </Button>
          <SegmentedControl
            ariaLabel={t("common.fit")}
            size="sm"
            value={fitMode}
            onValueChange={setFitMode}
            options={[
              { value: "fill", label: t("common.fill") },
              { value: "fit", label: t("common.fit") },
            ]}
          />
        </div>
        <div className="space-y-4">
          {hasMultiplePages && (
            <div className="rounded-xl border border-border/80 bg-muted/30 px-3.5 py-2 text-xs text-muted-foreground">
              {t("pages.asset.multiPageHint", { count: pages.length })}
            </div>
          )}
          {pages.map((page, index) => (
            <AssetPageImage
              key={page.asset_key}
              asset={page}
              index={index}
              current={page.asset_key === activeAsset?.asset_key}
              privateAsset={page.private_resource === true || (visibilityByAsset[page.asset_key] === "private" && page.uploader_user_id !== me?.user_id)}
              privateAssetImage={siteConfig?.private_asset_image || "/jelly.jpg"}
              onZoom={() => setLightboxIndex(index)}
            />
          ))}
        </div>
      </div>

      <aside className="space-y-4 lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:self-start lg:overflow-y-auto lg:overscroll-contain lg:pr-2">
        <div>
          <h1 className="text-xl font-semibold leading-tight">
            {asset.title || asset.asset_key}
          </h1>
          {asset.artist && (
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span>{t("pages.asset.byArtist", { artist: asset.artist })}</span>
              {artistUrl && (
                <a
                  href={artistUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-primary underline-offset-4 hover:underline"
                >
                  [{t("pages.asset.artistHome")}]
                </a>
              )}
            </p>
          )}
          <div className="mt-2 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
            <span className="rounded-md border border-border px-2 py-0.5">
              {asset.source}#{asset.source_id}
            </span>
            {hasMultiplePages && (
              <span className="rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-primary">
                {pages.length}P
              </span>
            )}
            {activeAsset?.page_index !== null && activeAsset?.page_index !== undefined && (
              <span className="rounded-md border border-border px-2 py-0.5">
                P{activeAsset.page_index + 1}
              </span>
            )}
            {activeAsset?.width && activeAsset.height && (
              <span className="rounded-md border border-border px-2 py-0.5">
                {activeAsset.width}×{activeAsset.height}
              </span>
            )}
            {asset.duplicate_of && (
              <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-amber-500">
                {t("pages.asset.duplicateOf", { assetKey: asset.duplicate_of })}
              </span>
            )}
            {asset.deletion_status && (
              <span className="rounded-md border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-destructive">
                {asset.deletion_status === "pending_cleanup" ? t("pages.asset.pendingCleanup") : asset.deletion_status}
                {asset.deleted_by_username && ` · by ${asset.deleted_by_username}`}
              </span>
            )}
          </div>
        </div>

        {hasMultiplePages && (
          <section className="space-y-2 rounded-xl border border-border/80 bg-card/75 p-3">
            <h2 className="text-sm font-medium">{t("pages.asset.pageDirectory")}</h2>
            <div className="grid max-h-60 grid-cols-5 gap-1.5 overflow-auto pr-1">
              {pages.map((page, index) => (
                <a
                  key={page.asset_key}
                  href={`#${encodeURIComponent(page.asset_key)}`}
                  className={cn(
                    "rounded-lg border border-border bg-background px-2 py-1 text-center text-xs transition-all duration-150 hover:border-primary/40 hover:bg-accent active:scale-95",
                    page.asset_key === activeAsset?.asset_key && "border-primary/60 bg-primary/10 font-medium text-primary shadow-sm"
                  )}
                  title={page.original_filename || page.asset_key}
                  onClick={() => setActiveAssetKey(page.asset_key)}
                >
                  {page.page_index !== null ? page.page_index + 1 : index + 1}
                </a>
              ))}
            </div>
          </section>
        )}

        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={downloadOriginal} disabled={downloading}>
            {downloading ? <Spinner className="h-4 w-4" /> : <Download className="h-4 w-4" />}
            {t("pages.asset.original")}
          </Button>
          {me?.user_id && activeAsset?.uploader_user_id === me.user_id && (
            <>
              <Button
                size="sm"
                onClick={() => void toggleVisibility()}
                disabled={visibilityBusy}
                className={visibility === "public" ? "border-sky-400 bg-sky-400 text-white hover:bg-sky-500" : "border-border bg-muted/50 text-muted-foreground opacity-75 hover:bg-muted hover:opacity-100"}
                variant="outline"
              >
                {visibilityBusy ? <Spinner className="h-4 w-4" /> : null}
                {visibility === "public" ? t("pages.asset.visibilityPublic") : t("pages.asset.visibilityPrivate")}
              </Button>
              {hasMultiplePages && (
                <Button size="sm" variant="outline" onClick={() => void toggleAllPagesVisibility()} disabled={visibilityBusy}>
                  {t("pages.asset.visibilityAllPages")}
                </Button>
              )}
            </>
          )}
          {asset.original_url && (
            <Button asChild variant="outline" size="sm">
              <a href={asset.original_url} target="_blank" rel="noreferrer">
                <ExternalLink className="h-4 w-4" /> {t("pages.asset.source")}
              </a>
            </Button>
          )}
          {artworkUrl && (
            <Button asChild variant="outline" size="sm">
              <a href={artworkUrl} target="_blank" rel="noreferrer">
                <ExternalLink className="h-4 w-4" /> {t("pages.asset.artworkPage")}
              </a>
            </Button>
          )}
          {canDeleteRequest && !asset.deletion_status && (
            <Button
              variant="destructive"
              size="sm"
              onClick={requestDelete}
              disabled={deleting}
            >
              {deleting ? <Spinner className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
              {t("pages.asset.delete")}
            </Button>
          )}
          {canDelete && asset.deletion_status === "pending_cleanup" && (
            <Button
              variant="destructive"
              size="sm"
              onClick={purgeAsset}
              disabled={deleting}
            >
              {deleting ? <Spinner className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
              {t("pages.asset.purge")}
            </Button>
          )}
        </div>

        {shareLink && (
          <div className="animate-slide-down rounded-xl border border-primary/35 bg-primary/5 p-3 text-xs">
            <span className="mr-2 font-medium text-primary">{t("pages.asset.shareCreated")}</span>
            <code className="break-all text-foreground">{shareLink}</code>
          </div>
        )}

        {asset.description && (
          <section className="space-y-2 rounded-xl border border-border/80 bg-card/75 p-3">
            <h2 className="text-sm font-medium">{t("pages.asset.description")}</h2>
            <p className="whitespace-pre-wrap break-words text-xs leading-5 text-muted-foreground">
              {asset.description}
            </p>
          </section>
        )}

        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">{t("pages.asset.tags")}</h2>
            {token && !editing && (
              <Button variant="ghost" size="sm" onClick={startEdit}>
                <TagsIcon className="h-3.5 w-3.5" /> {t("pages.asset.edit")}
              </Button>
            )}
          </div>

          {editing ? (
            <div className="animate-fade-in space-y-2">
              <textarea
                value={draftTags}
                onChange={(e) => setDraftTags(e.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") setEditing(false);
                }}
                rows={4}
                placeholder="character:misaka_mikoto series:toaru rating:safe"
                className="w-full rounded-lg border border-input bg-background/80 p-2 font-mono text-xs focus-ring"
              />
              <p className="text-[11px] text-muted-foreground">
                {t("pages.asset.editTagsHint")}
              </p>
              <div className="flex gap-2">
                <Button size="sm" onClick={saveTags} disabled={saving}>
                  {saving ? <Spinner className="h-3.5 w-3.5" /> : null} {t("common.save")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setEditing(false)}
                  disabled={saving}
                >
                  {t("common.cancel")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {visibleTags.length === 0 && (
                <span className="text-xs text-muted-foreground">{t("pages.asset.untagged")}</span>
              )}
              {visibleTags.map((tag) => (
                <Link
                  key={tag}
                  href={`/?q=${encodeURIComponent(tag)}`}
                  className="rounded-full transition-transform duration-150 hover:-translate-y-px active:scale-95"
                >
                  <Badge variant={tagCategory(tag) as never} className="cursor-pointer">
                    <span className="opacity-60">{tagCategory(tag)}:</span>{" "}
                    {tagLabel(tag, tagDetails.get(tag)?.labels, locale)}
                  </Badge>
                </Link>
              ))}
            </div>
          )}
        </section>

        {asset.pixiv_tags && asset.pixiv_tags.length > 0 && (
          <section>
            <h2 className="mb-2 text-sm font-medium">{t("pages.asset.sourceTags")}</h2>
            <div className="flex flex-wrap gap-1.5">
              {(asset.pixiv_tag_details?.length ? asset.pixiv_tag_details : asset.pixiv_tags.map((tag) => ({ name: tag, translated_name: null, source_tag: sourceTagQuery(tag) }))).map((tag) => {
                const query = tag.source_tag || sourceTagQuery(tag.name, tag.translated_name);
                const label = sourceTagLabel(tag.name, tag.translated_name, locale);
                const secondary = sourceTagSecondaryLabel(tag.name, tag.translated_name, locale);
                return (
                  <Link
                    key={tag.name}
                    href={`/?q=${encodeURIComponent(query)}`}
                    title={query}
                    className="rounded-full border border-dashed border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[11px] text-cyan-600 transition-all duration-150 hover:-translate-y-px hover:border-cyan-500/60 hover:bg-cyan-500/15 active:scale-95 dark:text-cyan-400"
                  >
                    {label}
                    {secondary && <span className="ml-1 opacity-70">/ {secondary}</span>}
                  </Link>
                );
              })}
            </div>
          </section>
        )}

        {canTranscode && (
          <Collapsible
            title={t("pages.asset.shareTools")}
            icon={<Share2 className="h-4 w-4" />}
            badge={
              activeShareCount > 0 ? (
                <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                  {activeShareCount}
                </span>
              ) : undefined
            }
            contentClassName="space-y-4"
          >
            <div className="space-y-2">
              <div className="text-xs font-medium text-muted-foreground">{t("pages.asset.shareLinksTitle")}</div>
              <div className="grid gap-2">
                <Input
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  value={sharePassword}
                  onChange={(event) => setSharePassword(event.target.value)}
                  placeholder={t("pages.asset.sharePasswordPlaceholder")}
                  className="h-8 text-xs"
                />
                <div className="flex items-center gap-2">
                  <DateTimePicker
                    mode="datetime"
                    value={shareExpiresAt}
                    onValueChange={setShareExpiresAt}
                    ariaLabel={t("pages.asset.shareExpiryInput")}
                    placeholder={t("pages.asset.shareExpiryInput")}
                    align="end"
                    className="min-w-0 flex-1"
                    triggerClassName="h-8"
                  />
                  <Button variant="outline" size="sm" onClick={createPublicShareLink} disabled={sharing}>
                    {sharing ? <Spinner className="h-3.5 w-3.5" /> : <ExternalLink className="h-3.5 w-3.5" />}
                    {t("pages.asset.share")}
                  </Button>
                </div>
              </div>
              {shareLinks.length > 0 && (
                <div className="divide-y divide-border rounded-lg border border-border">
                  {shareLinks.map((link) => {
                    const expired = link.expires_at ? new Date(link.expires_at).getTime() <= Date.now() : false;
                    const revoked = Boolean(link.revoked_at);
                    return (
                      <div key={link.id} className="flex flex-wrap items-center justify-between gap-2 p-2 text-xs">
                        <div className="min-w-0">
                          <code>{link.token_prefix}…</code>
                          <span className="ml-2 text-muted-foreground">
                            {link.is_public ? t("pages.asset.sharePublic") : t("pages.asset.sharePrivate")} ·{" "}
                            {t("pages.asset.shareAccessCount", { count: link.access_count })}
                          </span>
                          <div className="mt-0.5 text-[11px] text-muted-foreground">
                            {link.expires_at ? t("pages.asset.shareExpires", { time: formatDateTime(link.expires_at, locale) }) : t("pages.asset.shareNoExpiry")}
                          </div>
                        </div>
                        {revoked || expired ? (
                          <Badge variant="outline">{t(revoked ? "pages.asset.shareRevokedStatus" : "pages.asset.shareExpiredStatus")}</Badge>
                        ) : (
                          <Button variant="outline" size="sm" onClick={() => void revokeShareLink(link.id)}>
                            {t("pages.asset.revokeShare")}
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="space-y-2 border-t border-border/70 pt-3">
              <div className="text-xs font-medium text-muted-foreground">{t("pages.asset.shortLinksTitle")}</div>
              <div className="grid gap-2">
                <input
                  value={shortSlug}
                  onChange={(event) => setShortSlug(event.target.value)}
                  placeholder={t("pages.asset.shortSlugPlaceholder")}
                  className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs focus-ring"
                />
                <div className="flex items-center gap-2">
                  <DateTimePicker
                    mode="datetime"
                    value={shortExpiresAt}
                    onValueChange={setShortExpiresAt}
                    ariaLabel={t("pages.asset.shortExpiresAt")}
                    placeholder={t("pages.asset.shortExpiresAt")}
                    align="end"
                    className="min-w-0 flex-1"
                    triggerClassName="h-8"
                  />
                  <Button variant="outline" size="sm" onClick={() => void createShortLink()} disabled={creatingShortLink}>
                    {t("pages.asset.createShortLink")}
                  </Button>
                </div>
              </div>
              {shortLinks.length > 0 && (
                <div className="divide-y divide-border rounded-lg border border-border">
                  {shortLinks.map((link) => {
                    const expired = link.expires_at ? new Date(link.expires_at).getTime() <= Date.now() : false;
                    const revoked = Boolean(link.revoked_at);
                    return (
                      <div key={link.id} className="flex flex-wrap items-center justify-between gap-2 p-2 text-xs">
                        <div>
                          <code>/s/{link.slug}</code>
                          <div className="mt-0.5 text-[11px] text-muted-foreground">
                            {link.expires_at ? formatDateTime(link.expires_at, locale) : t("pages.asset.shareNoExpiry")}
                          </div>
                        </div>
                        {revoked || expired ? (
                          <Badge variant="outline">{t(revoked ? "pages.asset.shareRevokedStatus" : "pages.asset.shareExpiredStatus")}</Badge>
                        ) : (
                          <Button variant="outline" size="sm" onClick={() => void revokeShortLink(link.id)}>
                            {t("pages.asset.revokeShare")}
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {shareGroups.length > 0 && (
              <div className="space-y-2 border-t border-border/70 pt-3">
                <div className="text-xs font-medium text-muted-foreground">{t("pages.asset.shareGroupsTitle")}</div>
                <div className="flex flex-wrap items-center gap-2">
                  <SelectMenu
                    ariaLabel={t("pages.asset.selectShareGroup")}
                    value={selectedShareGroup}
                    onValueChange={setSelectedShareGroup}
                    size="sm"
                    align="start"
                    fullWidth
                    className="min-w-[10rem] flex-1"
                    options={[
                      { value: "", label: t("pages.asset.selectShareGroup") },
                      ...shareGroups.map((group) => ({ value: String(group.id), label: group.name })),
                    ]}
                  />
                  <SelectMenu
                    ariaLabel={t("admin.access.permission")}
                    value={shareGroupPermission}
                    onValueChange={(next) => setShareGroupPermission(next as "view" | "edit" | "upload")}
                    size="sm"
                    align="start"
                    options={[
                      { value: "view", label: t("pages.asset.shareView") },
                      { value: "edit", label: t("pages.asset.shareEdit") },
                      { value: "upload", label: t("pages.asset.shareUpload") },
                    ]}
                  />
                  <Button variant="outline" size="sm" disabled={!selectedShareGroup} onClick={() => void bindSelectedShareGroup()}>
                    {t("pages.asset.bindShareGroup")}
                  </Button>
                </div>
                {assetGroupBindings.length > 0 && (
                  <div className="divide-y divide-border rounded-lg border border-border">
                    {assetGroupBindings.map((binding) => (
                      <div key={`${binding.group_id}-${binding.permission}`} className="flex items-center justify-between gap-2 p-2 text-xs">
                        <span>{binding.group_name} · {binding.permission}</span>
                        <Button variant="ghost" size="sm" onClick={() => void unbindShareGroup(binding.group_id)}>
                          {t("pages.asset.unbindShareGroup")}
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </Collapsible>
        )}

        {canTranscode && (
          <Collapsible
            title={t("pages.asset.mediaTools")}
            icon={<SlidersHorizontal className="h-4 w-4" />}
          >
            <div className="flex items-center gap-2">
              <SelectMenu
                ariaLabel={t("pages.asset.transcodeFormat")}
                value={targetFormat}
                onValueChange={(next) => setTargetFormat(next as "auto" | "avif" | "webp")}
                size="sm"
                align="start"
                fullWidth
                className="flex-1"
                options={[
                  { value: "auto", label: t("pages.asset.transcodeAuto") },
                  { value: "avif", label: t("pages.asset.transcodeAvif"), disabled: Boolean(asset.is_animated) },
                  { value: "webp", label: t("pages.asset.transcodeWebp") },
                ]}
              />
              <Button variant="outline" size="sm" onClick={startTranscode} disabled={transcoding}>
                {transcoding ? <Spinner className="h-3.5 w-3.5" /> : <Code2 className="h-3.5 w-3.5" />}
                {t("pages.asset.retranscode")}
              </Button>
            </div>
          </Collapsible>
        )}

        <ThemeSlot name="asset.detail.sidebar" props={{ asset: activeAsset ?? asset }} />

        <Collapsible
          title={t("pages.asset.developerTools")}
          icon={<Link2 className="h-4 w-4" />}
          contentClassName="space-y-4"
        >
          <ApiLinksSection
            asset={activeAsset ?? asset}
            pageLabel={hasMultiplePages ? `P${activePageIndex + 1} / ${pages.length}` : undefined}
          />
          <section className="space-y-1 border-t border-border/70 pt-3 text-xs text-muted-foreground">
            <div>
              asset_key:{" "}
              <code className="rounded bg-muted px-1 py-0.5 text-[11px] text-foreground">
                {activeAsset?.asset_key ?? asset.asset_key}
              </code>
            </div>
            <div className="break-all">
              sha256:{" "}
              <code className="rounded bg-muted px-1 py-0.5 text-[11px] text-foreground">
                {activeAsset?.source_file_sha256 ?? asset.source_file_sha256}
              </code>
            </div>
          </section>
        </Collapsible>

        <Button variant="ghost" size="sm" onClick={() => refetch()}>
          {t("common.refresh")}
        </Button>
      </aside>

      <ImageLightbox
        pages={pages}
        index={lightboxIndex}
        onIndexChange={setLightboxIndex}
      />
    </div>
  );
}

type ApiLink = {
  label: string;
  hint: string;
  href: string;
  size?: number | null;
  filename?: string;
  needsAuth?: boolean;
  external?: boolean;
};

function AssetPageImage({
  asset,
  index,
  current,
  privateAsset,
  privateAssetImage,
  onZoom,
}: {
  asset: Asset;
  index: number;
  current: boolean;
  privateAsset: boolean;
  privateAssetImage: string;
  onZoom: () => void;
}) {
  const { t } = useI18n();
  const { fitMode } = useContentPreferences();
  const [loaded, setLoaded] = useState(false);
  const isVideo = isVideoMedia(asset.mime_type);
  const isGif = isAnimatedGifMedia(asset.source_type);
  const canZoom = !privateAsset && !isVideo;
  return (
    <section
      id={asset.asset_key}
      className={cn(
        "scroll-mt-20 overflow-hidden rounded-xl border bg-card transition-colors duration-200",
        current ? "border-primary/45 shadow-sm" : "border-border"
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-xs">
        <div className="min-w-0 truncate text-muted-foreground">
          <span className="font-medium text-foreground">P{asset.page_index !== null ? asset.page_index + 1 : index + 1}</span>
          <span className="mx-1.5">·</span>
          <span title={asset.original_filename || asset.asset_key}>{asset.original_filename || asset.asset_key}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {asset.width && asset.height && (
            <span className="text-muted-foreground">{asset.width}×{asset.height}</span>
          )}
          {canZoom && (
            <button
              type="button"
              onClick={onZoom}
              title={t("pages.asset.zoomHint")}
              aria-label={t("pages.asset.zoomHint")}
              className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-ring"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
      <div className="group relative bg-muted">
        {privateAsset ? <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 bg-muted p-6 text-center"><img src={privateAssetImage} alt="" className="max-h-64 max-w-full rounded-md object-contain" /><span className="text-sm font-medium text-muted-foreground">{t("pages.asset.privateResource")}</span></div> : <>
        {!loaded && (
          <div
            className="skeleton"
            style={{
              paddingTop: asset.width && asset.height
                ? `${(asset.height / asset.width) * 100}%`
                : "75%",
            }}
          />
        )}
        {isVideo ? (
          <video
            src={fileUrl.original(asset.asset_key)}
            controls={!isGif}
            autoPlay={isGif}
            loop={isGif}
            muted={isGif}
            playsInline
            preload={isGif ? "auto" : "metadata"}
            onLoadedMetadata={() => setLoaded(true)}
            onError={() => setLoaded(true)}
            className={cn(
              "h-auto w-full transition-opacity duration-300",
              fitMode === "fit" && "max-h-[calc(100dvh-8rem)] object-contain",
              isGif ? "bg-muted" : "bg-black",
              loaded ? "block opacity-100" : "absolute inset-0 opacity-0"
            )}
          >
            {t("pages.asset.videoUnsupported")}
          </video>
        ) : (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img
            src={fileUrl.preview(asset.asset_key)}
            alt={asset.title || asset.asset_key}
            onLoad={() => setLoaded(true)}
            onClick={onZoom}
            title={t("pages.asset.zoomHint")}
            className={cn(
              "h-auto w-full cursor-zoom-in bg-muted transition-opacity duration-300",
              fitMode === "fit" ? "max-h-[calc(100dvh-8rem)] object-contain" : "object-cover",
              loaded ? "block opacity-100" : "absolute inset-0 opacity-0"
            )}
          />
        )}
        </>}
      </div>
    </section>
  );
}

function ApiLinksSection({
  asset,
  pageLabel,
}: {
  asset: Asset;
  pageLabel?: string;
}) {
  const { locale, t } = useI18n();
  const assetKey = asset.asset_key;
  const [exampleFormat, setExampleFormat] = useState<"curl" | "fetch" | "python">("curl");
  const [examples, setExamples] = useState<Record<string, Record<string, string>>>(() => localApiExamples(assetKey));
  const [examplesError, setExamplesError] = useState(false);

  useEffect(() => {
    let active = true;
    NyaApi.assetApiExamples(assetKey).then((response) => {
      if (active) setExamples(response.formats);
    }).catch(() => {
      if (active) setExamplesError(true);
    });
    return () => { active = false; };
  }, [assetKey]);
  const links = useMemo<ApiLink[]>(() => {
    const items: ApiLink[] = [
      {
        label: t("pages.asset.apiJson"),
        hint: t("pages.asset.apiJsonHint"),
        href: `/api/assets/${encodeURIComponent(assetKey)}`,
      },
      {
        label: t("pages.asset.original"),
        hint: t("pages.asset.apiOriginalHint", { filename: asset.original_filename ? ` • ${asset.original_filename}` : "" }),
        href: fileUrl.original(assetKey),
        size: asset.file_size ?? null,
        filename: asset.original_filename || assetKey,
        needsAuth: true,
      },
      {
        label: t("pages.asset.apiPreview"),
        hint: t("pages.asset.apiPreviewHint"),
        href: asset.preview_url || fileUrl.preview(assetKey),
        size: asset.preview_file_size ?? null,
        filename: `${assetKey}-preview`,
      },
      {
        label: t("pages.asset.apiThumb"),
        hint: t("pages.asset.apiThumbHint"),
        href: asset.thumb_url || fileUrl.thumb(assetKey),
        size: asset.thumb_file_size ?? null,
        filename: `${assetKey}-thumb`,
      },
    ];
    if (asset.original_path) {
      items.push({
        label: t("pages.asset.apiStoragePath"),
        hint: t("pages.asset.apiStoragePathHint"),
        href: asset.original_path,
        external: false,
      });
    }
    return items;
  }, [asset, assetKey, t]);

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 className="text-sm font-medium">{t("pages.asset.resourceLinks")}</h2>
          {asset.crawl_time && (
            <span
              className="truncate text-[11px] font-normal text-muted-foreground"
              title={t("pages.asset.addedAt", { time: asset.crawl_time })}
            >
              {t("pages.asset.addedAt", { time: formatDateTime(asset.crawl_time, locale) })}
            </span>
          )}
        </div>
        {pageLabel && (
          <span className="rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-[11px] text-primary">
            {t("pages.asset.currentPage", { page: pageLabel })}
          </span>
        )}
      </div>
      <div className="space-y-1.5 rounded-lg border border-border bg-muted/30 p-2">
        {links.map((link) => (
          <ApiLinkRow key={link.label} {...link} />
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground">
        {t("pages.asset.resourceLinksHint")}
      </p>
      <section className="space-y-2 rounded-lg border border-border bg-muted/30 p-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-xs font-medium"><Code2 className="h-3.5 w-3.5" />{t("pages.asset.apiExamples")}</h3>
            <SelectMenu
              ariaLabel={t("pages.asset.apiExampleFormat")}
              value={exampleFormat}
              onValueChange={(next) => setExampleFormat(next as typeof exampleFormat)}
              size="sm"
              align="end"
              options={[
                { value: "curl", label: "curl" },
                { value: "fetch", label: "fetch" },
                { value: "python", label: "Python requests" },
              ]}
            />
          </div>
          <div className="space-y-1.5">
            {Object.entries(examples[exampleFormat] ?? {}).map(([name, value]) => (
              <ExampleCode key={name} label={name} value={value} />
            ))}
          </div>
          {examplesError && <p className="text-[11px] text-muted-foreground">{t("pages.asset.apiExamplesOffline")}</p>}
      </section>
    </section>
  );
}

function localApiExamples(assetKey: string): Record<string, Record<string, string>> {
  const encoded = encodeURIComponent(assetKey);
  const endpoint = `/api/assets/${encoded}`;
  return {
    curl: {
      metadata: `curl -H "Authorization: Bearer <token>" https://your-host${endpoint}`,
      original: `curl -H "Authorization: Bearer <token>" -o original.bin https://your-host${endpoint}/original`,
      upload: 'curl -X POST -H "Authorization: Bearer <token>" -F "file=@image.jpg" -F "visibility=private" https://your-host/api/assets',
    },
    fetch: {
      metadata: `fetch("https://your-host${endpoint}", { headers: { Authorization: "Bearer <token>" } })`,
      original: `fetch("https://your-host${endpoint}/original", { headers: { Authorization: "Bearer <token>" } })`,
    },
    python: {
      metadata: `requests.get("https://your-host${endpoint}", headers={"Authorization": "Bearer <token>"})`,
      original: `requests.get("https://your-host${endpoint}/original", headers={"Authorization": "Bearer <token>"})`,
    },
  };
}

function ExampleCode({ label, value }: { label: string; value: string }) {
  const toast = useToast();
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success(t("common.copied"));
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      toast.error(t("pages.asset.copyFailed"));
    }
  }
  return (
    <div className="flex items-start gap-2 rounded-md border border-border bg-background p-2">
      <div className="min-w-0 flex-1">
        <div className="mb-1 text-[10px] uppercase text-muted-foreground">{label}</div>
        <code className="block whitespace-pre-wrap break-all text-[11px] text-foreground">{value}</code>
      </div>
      <button type="button" onClick={copy} title={t("common.copyLink")} className="rounded-md border border-border p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground">
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}

function ApiLinkRow({ label, hint, href, size, filename, needsAuth }: ApiLink) {
  const toast = useToast();
  const { token } = useAuth();
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [opening, setOpening] = useState(false);

  async function copy() {
    try {
      const absolute = href.startsWith("http")
        ? href
        : typeof window !== "undefined"
          ? `${window.location.origin}${href.startsWith("/") ? href : `/${href}`}`
          : href;
      await navigator.clipboard.writeText(absolute);
      setCopied(true);
      toast.success(t("common.copied"));
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(t("pages.asset.copyFailed"));
    }
  }

  async function openInNewTab() {
    setOpening(true);
    const previewWindow = window.open("", "_blank");
    if (previewWindow) {
      previewWindow.opener = null;
      writeResourceWindow(previewWindow, label, `<main class="message">${escapeHtml(t("common.loading"))}</main>`);
    }
    try {
      const absolute = href.startsWith("http")
        ? href
        : `${window.location.origin}${href.startsWith("/") ? href : `/${href}`}`;
      const bearer = readToken();
      const res = await fetch(absolute, {
        headers: bearer ? { authorization: `Bearer ${bearer}` } : undefined,
        credentials: "same-origin",
      });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      const blob = await res.blob();
      const responseFilename = filenameFromDisposition(res.headers.get("content-disposition"));
      await openBlobResource(blob, label, responseFilename || filename || label, previewWindow, {
        cannotPreview: t("pages.asset.fileCannotPreview"),
        downloadFile: t("pages.asset.downloadFile"),
      });
    } catch (e: unknown) {
      previewWindow?.close();
      toast.error(e instanceof Error ? e.message : t("pages.asset.openFailed"));
    } finally {
      setOpening(false);
    }
  }

  const isHttp = href.startsWith("/") || href.startsWith("http");
  const showOpen = isHttp && (!needsAuth || token);

  return (
    <div className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-background/60">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-foreground">
          <span className="font-medium">{label}</span>
          {size != null && (
            <span className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground">
              {formatBytes(size)}
            </span>
          )}
          {needsAuth && !token && (
            <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1 text-[10px] text-amber-500">
              {t("pages.asset.neededAuth")}
            </span>
          )}
        </div>
        <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
          {hint}
        </div>
        <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground" title={href}>
          {href}
        </div>
      </div>
      <button
        type="button"
        onClick={copy}
        title={t("common.copyLink")}
        className="rounded-md border border-border p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
      {showOpen && (
        <button
          type="button"
          onClick={openInNewTab}
          disabled={opening}
          title={t("common.openInNewTab")}
          className="rounded-md border border-border p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          {opening ? <Spinner className="h-3.5 w-3.5" /> : <ExternalLink className="h-3.5 w-3.5" />}
        </button>
      )}
    </div>
  );
}

function artistHomeUrl(asset: Asset): string | null {
  if (asset.source.toLowerCase() !== "pixiv") return null;
  const artistId = asset.artist_id.trim();
  return artistId ? `https://www.pixiv.net/users/${encodeURIComponent(artistId)}` : null;
}

function artworkHomeUrl(asset: Asset): string | null {
  switch (asset.source.toLowerCase()) {
    case "pixiv": {
      const sourceId = asset.source_id.trim();
      return sourceId ? `https://www.pixiv.net/artworks/${encodeURIComponent(sourceId)}` : null;
    }
    default:
      return null;
  }
}

function formatBytes(value: number | null | undefined): string {
  if (value == null) return "-";
  const units = ["B", "KB", "MB", "GB"];
  let size = value;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index++;
  }
  return `${size.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function filenameFromDisposition(value: string | null): string | null {
  if (!value) return null;
  const utf8Match = value.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) return decodeURIComponent(utf8Match[1]);
  const plainMatch = value.match(/filename="?([^";]+)"?/i);
  return plainMatch?.[1] ?? null;
}

async function openBlobResource(
  blob: Blob,
  title: string,
  filename: string,
  existingWindow: Window | null,
  messages: { cannotPreview: string; downloadFile: string },
): Promise<void> {
  const target = existingWindow ?? window.open("", "_blank");
  const objectUrl = URL.createObjectURL(blob);
  if (!target) {
    window.open(objectUrl, "_blank");
    return;
  }

  target.opener = null;
  const type = (blob.type || "application/octet-stream").toLowerCase();
  let body: string;
  if (type.startsWith("image/")) {
    body = `<main class="media"><img src="${escapeHtml(objectUrl)}" alt="${escapeHtml(filename)}" /></main>`;
  } else if (type.startsWith("video/")) {
    body = `<main class="media"><video src="${escapeHtml(objectUrl)}" controls autoplay loop></video></main>`;
  } else if (type.includes("json") || type.startsWith("text/")) {
    body = `<main class="text"><pre>${escapeHtml(await blob.text())}</pre></main>`;
  } else {
    body = `
      <main class="message">
        <h1>${escapeHtml(filename)}</h1>
        <p>${escapeHtml(messages.cannotPreview)}</p>
        <p class="meta">${escapeHtml(type)} · ${formatBytes(blob.size)}</p>
        <a href="${escapeHtml(objectUrl)}" download="${escapeHtml(filename)}">${escapeHtml(messages.downloadFile)}</a>
      </main>
    `;
  }
  writeResourceWindow(target, title, body);
}

function writeResourceWindow(target: Window, title: string, body: string): void {
  target.document.open();
  target.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    :root { color-scheme: dark light; }
    body {
      margin: 0;
      min-height: 100vh;
      background: #111;
      color: #f5f5f5;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .media {
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 16px;
      box-sizing: border-box;
    }
    img, video {
      display: block;
      max-width: 100%;
      max-height: calc(100vh - 32px);
      object-fit: contain;
    }
    .text, .message {
      box-sizing: border-box;
      width: min(960px, calc(100vw - 32px));
      margin: 0 auto;
      padding: 32px 0;
    }
    pre {
      white-space: pre-wrap;
      word-break: break-word;
      font: 13px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace;
    }
    h1 {
      margin: 0 0 12px;
      font-size: 18px;
    }
    p {
      color: #cfcfcf;
      line-height: 1.5;
    }
    .meta {
      font-size: 12px;
      color: #999;
    }
    a {
      color: #fff;
    }
  </style>
</head>
<body>${body}</body>
</html>`);
  target.document.close();
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}
