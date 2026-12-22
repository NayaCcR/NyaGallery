import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useCanGoBack, useNavigate, useRouter } from "@tanstack/react-router";
import {
  ArrowLeft,
  Camera,
  Clock,
  Code2,
  Cpu,
  Download,
  ExternalLink,
  Heart,
  ImageOff,
  Layers,
  Link2,
  Lock,
  Maximize2,
  MessageSquare,
  PencilLine,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Share2,
  SlidersHorizontal,
  Tags as TagsIcon,
  Trash2,
} from "lucide-react";
import {
  Badge,
  Button,
  Collapsible,
  ConfirmDialog,
  CopyButton,
  Input,
  SegmentedControl,
  SelectMenu,
  useToast,
} from "@nayaccr/ui";
import { AssetDescriptionCard } from "@/components/gallery/asset-description-card";
import { ImageLightbox } from "@/components/gallery/image-lightbox";
import { TextAssetReader } from "@/components/gallery/text-asset-reader";
import { EmptyHint, MetaRow, Page } from "@/components/layout/page";
import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { TagChip } from "@/components/ui/tag-chip";
import { TagChipInput } from "@/components/ui/tag-chip-input";
import { api, hasPermission } from "@/lib/api";
import type { AssetView } from "@/lib/types";
import { TAG_CATEGORY_ORDER, hashHue, ratingTone } from "@/lib/tag-style";
import { cn, getTextFormatBadge, isTextAsset, isVideoAsset, tagCategory } from "@/lib/utils";

const FIT_KEY = "nyagallery.gallery.fit";
const SYSTEM_CATEGORIES = new Set(["source", "type", "rating", "meta", "date", "uploader"]);

export function AssetDetailPage({ assetKey }: { assetKey: string }) {
  const { t } = useI18n();
  const { user, updatePreferences } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const canGoBack = useCanGoBack();

  const assetQuery = useQuery({
    queryKey: ["assets", "detail", assetKey],
    queryFn: () => api.getAsset(assetKey),
  });

  const asset = assetQuery.data;
  const [localFit, setLocalFit] = useState<"fill" | "fit">(() =>
    localStorage.getItem(FIT_KEY) === "fit" ? "fit" : "fill"
  );
  const fitMode = user?.preferences.view_fit ?? localFit;

  const setFitMode = (next: "fill" | "fit") => {
    setLocalFit(next);
    localStorage.setItem(FIT_KEY, next);
    if (user) void updatePreferences({ view_fit: next });
  };

  // Inline tags editing (matches original quick tag editor)
  const [editingTags, setEditingTags] = useState(false);
  const [draftTags, setDraftTags] = useState<string[]>([]);

  // Metadata collapsible form
  const [title, setTitle] = useState("");
  const [artistId, setArtistId] = useState("");
  const [artistName, setArtistName] = useState("");
  const [ageRating, setAgeRating] = useState("safe");
  const [visibility, setVisibility] = useState("public");

  // Media / transcode & UI state
  const [transcodeFmt, setTranscodeFmt] = useState<"auto" | "avif" | "webp">("auto");
  const [exampleLang, setExampleLang] = useState<"curl" | "fetch" | "python">("curl");
  const [lightboxAsset, setLightboxAsset] = useState<AssetView | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [fallbackKeys, setFallbackKeys] = useState<Record<string, boolean>>({});
  const [errorKeys, setErrorKeys] = useState<Record<string, boolean>>({});

  // Share links, short links & comments state
  const [sharePassword, setSharePassword] = useState("");
  const [shareExpireDays, setShareExpireDays] = useState("7");
  const [shareMaxUses, setShareMaxUses] = useState("0");
  const [createdShareUrl, setCreatedShareUrl] = useState("");
  const [shortSlug, setShortSlug] = useState("");
  const [createdShortUrl, setCreatedShortUrl] = useState("");
  const [commentText, setCommentText] = useState("");

  const siblingsQuery = useQuery({
    queryKey: ["assets", "siblings", assetKey],
    queryFn: () => api.assetSiblings(assetKey),
    enabled: Boolean(asset),
  });

  const likesQuery = useQuery({
    queryKey: ["assets", "likes", assetKey],
    queryFn: () => api.getLikes(assetKey),
    enabled: Boolean(asset),
  });

  const siteConfigQuery = useQuery({
    queryKey: ["site", "config"],
    queryFn: () => api.siteConfig(),
    staleTime: 60_000,
    retry: false,
  });
  const commentsEnabled = Boolean(siteConfigQuery.data?.comments_enabled);

  const commentsQuery = useQuery({
    queryKey: ["assets", "comments", assetKey],
    queryFn: () => api.listComments(assetKey),
    enabled: Boolean(asset && commentsEnabled),
  });

  const shareLinksQuery = useQuery({
    queryKey: ["assets", "share-links", assetKey],
    queryFn: () => api.listShareLinks(assetKey),
    enabled: Boolean(asset && user),
  });

  const shortLinksQuery = useQuery({
    queryKey: ["assets", "short-links", assetKey],
    queryFn: () => api.listShortLinks(assetKey),
    enabled: Boolean(asset && user),
  });

  const jobsQuery = useQuery({
    queryKey: ["transcode", "jobs", assetKey],
    queryFn: () => api.listTranscodeJobs({ asset_key: assetKey, limit: 5 }),
    enabled: Boolean(user && asset && !isTextAsset(asset)),
  });

  useEffect(() => {
    if (!asset) return;
    setTitle(asset.title || "");
    setArtistId(asset.artist_id || "");
    setArtistName(asset.artist_name || "");
    setAgeRating(asset.age_rating || "safe");
    setVisibility(asset.visibility || "public");
    setDraftTags(asset.canonical_tags || []);
    setEditingTags(false);
    setFallbackKeys({});
    setErrorKeys({});
    setCreatedShareUrl("");
    setCreatedShortUrl("");
  }, [asset]);

  const transcodeMutation = useMutation({
    mutationFn: () => api.triggerTranscode(assetKey, transcodeFmt),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["transcode", "jobs", assetKey] });
      toast({ variant: "success", title: t("转码任务已入队", "Transcode job queued") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const saveTagsMutation = useMutation({
    mutationFn: () =>
      api.patchAsset(assetKey, {
        canonical_tags: draftTags.map((s) => s.trim()).filter(Boolean),
      }),
    onSuccess: (updated) => {
      qc.setQueryData(["assets", "detail", assetKey], updated);
      void qc.invalidateQueries({ queryKey: ["assets", "list"] });
      setEditingTags(false);
      toast({ variant: "success", title: t("标签已保存", "Tags saved") });
    },
    onError: (err) => toast({ variant: "error", title: t("保存失败", "Save failed"), description: String(err) }),
  });

  const toggleLikeMutation = useMutation({
    mutationFn: () => (likesQuery.data?.liked ? api.unlikeAsset(assetKey) : api.likeAsset(assetKey)),
    onSuccess: (summary) => {
      qc.setQueryData(["assets", "likes", assetKey], summary);
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const addCommentMutation = useMutation({
    mutationFn: () => api.addComment(assetKey, commentText.trim()),
    onSuccess: () => {
      setCommentText("");
      void qc.invalidateQueries({ queryKey: ["assets", "comments", assetKey] });
      toast({ variant: "success", title: t("评论已发表", "Comment posted") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const deleteCommentMutation = useMutation({
    mutationFn: (id: string) => api.deleteComment(assetKey, id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["assets", "comments", assetKey] });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const createShareMutation = useMutation({
    mutationFn: () =>
      api.createShareLink(assetKey, {
        password: sharePassword.trim() || undefined,
        expire_days: Math.max(0, Number(shareExpireDays) || 0),
        max_uses: Math.max(0, Number(shareMaxUses) || 0),
      }),
    onSuccess: (res) => {
      const originStr = typeof window !== "undefined" ? window.location.origin : "";
      setCreatedShareUrl(`${originStr}${res.url}`);
      setSharePassword("");
      void qc.invalidateQueries({ queryKey: ["assets", "share-links", assetKey] });
      toast({ variant: "success", title: t("分享链接已生成", "Share link created") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const revokeShareMutation = useMutation({
    mutationFn: (id: string) => api.revokeShareLink(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["assets", "share-links", assetKey] });
      toast({ variant: "success", title: t("分享链接已撤销", "Share link revoked") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const createShortMutation = useMutation({
    mutationFn: () =>
      api.createShortLink(assetKey, {
        slug: shortSlug.trim() || undefined,
      }),
    onSuccess: (res) => {
      const originStr = typeof window !== "undefined" ? window.location.origin : "";
      setCreatedShortUrl(`${originStr}${res.url}`);
      setShortSlug("");
      void qc.invalidateQueries({ queryKey: ["assets", "short-links", assetKey] });
      toast({ variant: "success", title: t("短链已生成", "Short link created") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const revokeShortMutation = useMutation({
    mutationFn: (id: string) => api.revokeShortLink(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["assets", "short-links", assetKey] });
      toast({ variant: "success", title: t("短链已撤销", "Short link revoked") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const saveMetaMutation = useMutation({
    mutationFn: () =>
      api.patchAsset(assetKey, {
        title,
        artist_id: artistId,
        artist_name: artistName,
        age_rating: ageRating,
        visibility,
      }),
    onSuccess: (updated) => {
      qc.setQueryData(["assets", "detail", assetKey], updated);
      void qc.invalidateQueries({ queryKey: ["assets", "list"] });
      toast({ variant: "success", title: t("元数据已保存", "Metadata saved") });
    },
    onError: (err) => toast({ variant: "error", title: t("保存失败", "Save failed"), description: String(err) }),
  });

  const toggleVisibilityMutation = useMutation({
    mutationFn: (nextVis: "public" | "private") => api.patchAsset(assetKey, { visibility: nextVis }),
    onSuccess: (updated) => {
      qc.setQueryData(["assets", "detail", assetKey], updated);
      void qc.invalidateQueries({ queryKey: ["assets", "list"] });
      toast({
        variant: "success",
        title: updated.visibility === "public" ? t("已设为公开", "Set to public") : t("已设为私有", "Set to private"),
      });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const deleteMutation = useMutation({
    mutationFn: () => (asset?.deletion_status ? api.restoreAsset(assetKey) : api.deleteAsset(assetKey)),
    onSuccess: (updated) => {
      setConfirmDelete(false);
      qc.setQueryData(["assets", "detail", assetKey], updated);
      void qc.invalidateQueries({ queryKey: ["assets", "list"] });
      toast({
        variant: "success",
        title: updated.deletion_status ? t("已移入回收站", "Moved to trash") : t("已恢复作品", "Restored asset"),
      });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const tagGroups = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const tag of asset?.derived_tags || []) {
      const cat = tagCategory(tag);
      const list = groups.get(cat) || [];
      list.push(tag);
      groups.set(cat, list);
    }
    const ordered = [...groups.entries()].sort((a, b) => orderIndex(a[0]) - orderIndex(b[0]));
    return {
      primary: ordered.filter(([cat]) => !SYSTEM_CATEGORIES.has(cat)).flatMap(([, tags]) => tags),
      system: ordered.filter(([cat]) => SYSTEM_CATEGORIES.has(cat)).flatMap(([, tags]) => tags),
    };
  }, [asset?.derived_tags]);

  if (assetQuery.isLoading) {
    return (
      <div className="mx-auto grid w-full max-w-6xl gap-6 px-4 pb-10 pt-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="skeleton aspect-[4/3] rounded-2xl" />
        <div className="space-y-3">
          <div className="skeleton h-7 w-2/3 rounded-lg" />
          <div className="skeleton h-4 w-1/2 rounded-lg" />
          <div className="skeleton h-28 w-full rounded-xl" />
          <div className="skeleton h-12 w-full rounded-xl" />
          <div className="skeleton h-12 w-full rounded-xl" />
        </div>
      </div>
    );
  }

  if (assetQuery.error || !asset) {
    return (
      <Page width="narrow">
        <EmptyHint
          tone="error"
          icon={<ImageOff className="h-6 w-6" />}
          title={t("无法加载作品详情", "Failed to load asset")}
          description={assetQuery.error ? String(assetQuery.error) : undefined}
          action={
            <Link to="/">
              <Button variant="outline" size="sm">
                <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
                {t("返回画廊", "Back to Gallery")}
              </Button>
            </Link>
          }
        />
      </Page>
    );
  }

  const canEdit = hasPermission(user, "edit_tags");
  const canEditText = Boolean(user && (hasPermission(user, "admin") || hasPermission(user, "edit_tags") || asset.uploader_user_id === user.id));
  const canDelete = hasPermission(user, "delete");
  const isText = isTextAsset(asset);
  const canTranscode = Boolean(!isText && user && (hasPermission(user, "admin") || asset.uploader_user_id === user.id));
  const extra = (asset.extra || {}) as Record<string, unknown>;
  const camera = extra.camera as { make?: string; model?: string } | undefined;
  const gps = extra.gps as { latitude?: number; longitude?: number } | undefined;
  const aiGen = extra.ai_generation as
    | { engine?: string; prompt?: string; negative_prompt?: string; parameters?: Record<string, string> }
    | undefined;
  const hasExifOrAI = Boolean(camera || gps || aiGen);

  const displayTitle = asset.title || asset.original_filename;
  const artist = asset.artist_name || "";
  const rating = (asset.age_rating || "safe").toLowerCase();
  const isVideo = !isText && isVideoAsset(asset);
  const durationSec = typeof extra.duration_seconds === "number" ? extra.duration_seconds : undefined;
  const textCharCount = typeof extra.text_char_count === "number" ? extra.text_char_count : undefined;
  const currentVisibility = (asset.visibility || "public") as "public" | "private";
  const pages = !isText && siblingsQuery.data?.items && siblingsQuery.data.items.length > 0 ? siblingsQuery.data.items : [asset];
  const searchTag = (tag: string) => void navigate({ to: "/", search: { q: tag, media_type: isText ? "text" : undefined } });

  const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8080";
  const encodedKey = encodeURIComponent(asset.asset_key);
  const apiLinks = isText
    ? [
        { label: t("元数据 JSON", "Metadata JSON"), href: `/api/v1/assets/${encodedKey}`, external: true },
        { label: t("文本内容 JSON", "Text Content JSON"), href: `/api/v1/assets/${encodedKey}/text`, external: true },
        { label: t("原始文本文件", "Raw Text File"), href: asset.original_api_url, external: true },
        { label: t("归档路径", "Archive Path"), href: asset.original_path, external: false },
      ]
    : [
        { label: t("元数据 JSON", "Metadata JSON"), href: `/api/v1/assets/${encodedKey}`, external: true },
        { label: t("原图 / 原文件", "Original"), href: asset.original_api_url, external: true },
        { label: t("预览图", "Preview"), href: asset.preview_api_url, external: true },
        { label: t("缩略图", "Thumbnail"), href: asset.thumb_api_url, external: true },
        { label: t("归档路径", "Archive Path"), href: asset.original_path, external: false },
      ];
  const snippets: Record<"curl" | "fetch" | "python", string> = {
    curl: `curl -H "Authorization: Bearer <token>" "${origin}/api/v1/assets/${encodedKey}"`,
    fetch: `fetch("${origin}/api/v1/assets/${encodedKey}", { headers: { Authorization: "Bearer <token>" } })`,
    python: `requests.get("${origin}/api/v1/assets/${encodedKey}", headers={"Authorization": "Bearer <token>"})`,
  };

  return (
    <div className="mx-auto grid w-full max-w-6xl gap-6 px-4 pb-10 pt-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      {/* Left: Media stage (original header bar + framed artwork card) */}
      <div className="min-w-0">
        <div className="mb-3 flex items-center justify-between gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              if (canGoBack) {
                router.history.back();
              } else {
                void navigate({ to: isText ? "/texts" : "/" });
              }
            }}
          >
            <ArrowLeft className="mr-1.5 h-4 w-4" />
            {t("返回", "Back")}
          </Button>
          {!isText && (
            <SegmentedControl
              ariaLabel={t("显示模式", "Display mode")}
              size="sm"
              value={fitMode}
              onValueChange={setFitMode}
              options={[
                { value: "fill", label: t("填充", "Fill") },
                { value: "fit", label: t("适应", "Fit") },
              ]}
            />
          )}
        </div>

        {isText ? (
          <TextAssetReader asset={asset} canEdit={canEditText} />
        ) : (
        <div className="space-y-4">
          {pages.map((pageAsset, idx) => {
            const pNum = pageAsset.page_index !== undefined && pageAsset.page_index !== null ? pageAsset.page_index + 1 : idx + 1;
            const pIsVideo = isVideoAsset(pageAsset);
            const pUseOrig = Boolean(fallbackKeys[pageAsset.asset_key]);
            const pErr = Boolean(errorKeys[pageAsset.asset_key]);
            const pSrc = pUseOrig ? pageAsset.original_api_url : pageAsset.preview_api_url;
            return (
              <section
                key={pageAsset.asset_key}
                id={`page-${idx + 1}`}
                className={cn(
                  "ng-surface overflow-hidden scroll-mt-6",
                  pages.length > 1 && pageAsset.asset_key === asset.asset_key && "ring-1 ring-primary/40"
                )}
              >
                <div className="relative z-10 flex items-center justify-between gap-2 border-b border-border/70 bg-card/95 px-3.5 py-2 text-xs">
                  <div className="min-w-0 truncate text-muted-foreground">
                    <span className="font-medium text-foreground">P{pNum}</span>
                    <span className="mx-1.5">·</span>
                    <span title={pageAsset.original_filename || pageAsset.asset_key}>
                      {pageAsset.original_filename || pageAsset.asset_key}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {pageAsset.width && pageAsset.height ? (
                      <span className="ng-num text-muted-foreground">
                        {pageAsset.width}×{pageAsset.height}
                      </span>
                    ) : null}
                    {pages.length > 1 && pageAsset.asset_key !== asset.asset_key && (
                      <Link
                        to="/asset/$key"
                        params={{ key: pageAsset.asset_key }}
                        className="text-[11px] text-primary hover:underline"
                      >
                        {t("详情", "Details")}
                      </Link>
                    )}
                    {!pIsVideo && !pErr && (
                      <button
                        type="button"
                        onClick={() => setLightboxAsset(pageAsset)}
                        title={t("全屏查看", "View fullscreen")}
                        aria-label={t("全屏查看", "View fullscreen")}
                        className="ng-icon-btn focus-ring h-6 w-6"
                      >
                        <Maximize2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="group relative overflow-hidden bg-muted/60">
                  {!pIsVideo && !pErr && (
                    <img
                      aria-hidden
                      src={pageAsset.thumb_api_url}
                      alt=""
                      onError={(e) => {
                        e.currentTarget.style.display = "none";
                      }}
                      className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-30 blur-3xl saturate-150 dark:opacity-25"
                    />
                  )}
                  <div className={cn("relative flex items-center justify-center", fitMode === "fit" ? "min-h-[340px] p-2 sm:p-4" : "")}>
                    {pIsVideo ? (
                      <video
                        key={pageAsset.asset_key}
                        src={pageAsset.original_api_url}
                        poster={pageAsset.preview_api_url}
                        controls
                        playsInline
                        preload="metadata"
                        className={cn(
                          "w-full bg-black",
                          fitMode === "fit" ? "max-h-[calc(100dvh-10rem)] rounded-lg object-contain shadow-lg" : "h-auto"
                        )}
                      />
                    ) : pErr ? (
                      <div className="flex flex-col items-center gap-2 py-24 text-muted-foreground">
                        <ImageOff className="h-8 w-8" />
                        <span className="text-xs">{t("预览图加载失败", "Preview failed to load")}</span>
                      </div>
                    ) : (
                      <img
                        src={pSrc}
                        alt={pageAsset.title || pageAsset.original_filename}
                        onError={() => {
                          if (!pUseOrig) {
                            setFallbackKeys((prev) => ({ ...prev, [pageAsset.asset_key]: true }));
                          } else {
                            setErrorKeys((prev) => ({ ...prev, [pageAsset.asset_key]: true }));
                          }
                        }}
                        onClick={() => setLightboxAsset(pageAsset)}
                        title={t("点击放大查看", "Click to zoom")}
                        className={cn(
                          "cursor-zoom-in transition-opacity duration-300",
                          fitMode === "fit"
                            ? "max-h-[calc(100dvh-10rem)] w-auto max-w-full rounded-lg object-contain shadow-[var(--ng-shadow-md)]"
                            : "h-auto w-full object-cover"
                        )}
                      />
                    )}
                  </div>
                </div>
              </section>
            );
          })}
        </div>
        )}
      </div>

      {/* Right: Sticky airy sidebar with quick actions, inline tags & smooth Collapsible widgets */}
      <aside className="space-y-4 lg:sticky lg:top-6 lg:max-h-[calc(100vh-4rem)] lg:self-start lg:overflow-y-auto lg:overscroll-contain lg:pr-1">
        {/* Title, artist & compact meta badges */}
        <div>
          <h1 className="text-xl font-semibold leading-tight tracking-tight">{displayTitle}</h1>
          {artist && (
            <button
              type="button"
              onClick={() => searchTag(`artist:${artist.toLowerCase().replace(/\s+/g, "_")}`)}
              className="group/artist mt-1.5 inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-primary"
            >
              <span className="ng-avatar h-5 w-5 text-[10px]" style={{ ["--avatar-h" as string]: String(hashHue(artist)) }}>
                {artist.slice(0, 1).toUpperCase()}
              </span>
              <span className="font-medium text-foreground/85 group-hover/artist:text-primary">{artist}</span>
            </button>
          )}
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span className="rounded-md border border-border bg-card/70 px-2 py-0.5 font-mono text-[11px]">
              {asset.source}#{asset.source_id.slice(0, 12)}
            </span>
            <span
              className="ng-tag inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium"
              style={{ ["--tag" as string]: ratingTone(rating) }}
            >
              <span className="ng-tag-dot" />
              {rating === "safe" ? "Safe" : rating.toUpperCase().replace("R18", "R-18")}
            </span>
            {asset.width && asset.height ? (
              <span className="ng-num rounded-md border border-border bg-card/70 px-2 py-0.5 text-[11px]">
                {asset.width}×{asset.height}
              </span>
            ) : null}
            {asset.file_size ? (
              <span className="ng-num rounded-md border border-border bg-card/70 px-2 py-0.5 text-[11px]">
                {formatBytes(asset.file_size)}
              </span>
            ) : null}
            {isText ? (
              <>
                <span className="rounded-md border border-primary/35 bg-primary/10 px-2 py-0.5 font-mono text-[11px] font-medium text-primary">
                  {getTextFormatBadge(asset)}
                </span>
                {textCharCount !== undefined && (
                  <span className="ng-num rounded-md border border-border bg-card/70 px-2 py-0.5 text-[11px]">
                    {t(`${textCharCount} 字`, `${textCharCount} chars`)}
                  </span>
                )}
              </>
            ) : isVideo ? (
              <span className="rounded-md border border-primary/35 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                {durationSec ? `VIDEO · ${formatDuration(durationSec)}` : "VIDEO"}
              </span>
            ) : (
              asset.is_animated && (
                <span className="rounded-md border border-primary/35 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                  GIF
                </span>
              )
            )}
            {asset.is_ai_generated && (
              <span className="rounded-md border border-border bg-card/70 px-2 py-0.5 text-[11px]">AI</span>
            )}
            {asset.deletion_status && (
              <span className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-[11px] text-destructive">
                {t("已在回收站", "In trash")}
              </span>
            )}
          </div>
        </div>

        {/* Action buttons row */}
        <div className="flex flex-wrap gap-2">
          <a href={asset.original_api_url} target="_blank" rel="noreferrer">
            <Button size="sm">
              <Download className="mr-1.5 h-3.5 w-3.5" />
              {isText ? t("下载文本", "Download") : t("查看原图", "Original")}
            </Button>
          </a>
          <Button
            size="sm"
            variant={likesQuery.data?.liked ? "secondary" : "outline"}
            disabled={toggleLikeMutation.isPending}
            onClick={() => {
              if (!user) {
                toast({ variant: "warning", title: t("请先登录后点赞", "Sign in to like") });
                return;
              }
              toggleLikeMutation.mutate();
            }}
          >
            <Heart
              className={cn(
                "mr-1.5 h-3.5 w-3.5",
                likesQuery.data?.liked && "fill-rose-500 text-rose-500"
              )}
            />
            <span className="ng-num">{likesQuery.data?.count ?? 0}</span>
          </Button>
          {canEdit && (
            <Button
              size="sm"
              variant={currentVisibility === "public" ? "outline" : "secondary"}
              disabled={toggleVisibilityMutation.isPending}
              onClick={() =>
                toggleVisibilityMutation.mutate(currentVisibility === "public" ? "private" : "public")
              }
            >
              {currentVisibility === "public" ? t("公开可见", "Public") : t("仅自己可见", "Private")}
            </Button>
          )}
          {asset.original_url && (
            <a href={asset.original_url} target="_blank" rel="noreferrer">
              <Button variant="outline" size="sm">
                <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                {t("原作品页", "Source")}
              </Button>
            </a>
          )}
          {canDelete &&
            (asset.deletion_status ? (
              <Button variant="outline" size="sm" onClick={() => deleteMutation.mutate()} disabled={deleteMutation.isPending}>
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                {t("恢复", "Restore")}
              </Button>
            ) : (
              <Button variant="destructive" size="sm" onClick={() => setConfirmDelete(true)}>
                <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                {t("删除", "Delete")}
              </Button>
            ))}
        </div>

        {/* Artwork description / linked post text with provenance badge & inline editor */}
        <AssetDescriptionCard asset={asset} canEdit={canEditText} />

        {/* Multi-page directory jumper (when artwork has multiple pages) */}
        {pages.length > 1 && (
          <section className="space-y-2 rounded-xl border border-border/80 bg-card/80 p-3">
            <div className="flex items-center justify-between text-xs font-medium">
              <span className="inline-flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 text-primary" />
                {t(`页面目录 · 共 ${pages.length} 页`, `Pages · ${pages.length}`)}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {pages.map((p, idx) => {
                const num = p.page_index !== undefined && p.page_index !== null ? p.page_index + 1 : idx + 1;
                const isCurrent = p.asset_key === asset.asset_key;
                return (
                  <button
                    key={p.asset_key}
                    type="button"
                    onClick={() => {
                      document.getElementById(`page-${idx + 1}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
                    }}
                    className={cn(
                      "rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors",
                      isCurrent
                        ? "border-primary/60 bg-primary/15 text-primary"
                        : "border-border/80 bg-muted/40 text-muted-foreground hover:border-primary/40 hover:text-foreground"
                    )}
                  >
                    P{num}
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Inline Tags section (open by default, click Edit to modify inline) */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">{t("标签", "Tags")}</h2>
            {canEdit && !editingTags && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => {
                  setDraftTags(asset.canonical_tags || []);
                  setEditingTags(true);
                }}
              >
                <TagsIcon className="mr-1 h-3.5 w-3.5" />
                {t("编辑", "Edit")}
              </Button>
            )}
          </div>

          {editingTags ? (
            <div className="space-y-2">
              <TagChipInput
                value={draftTags}
                onChange={setDraftTags}
                placeholder="character:miku series:vocaloid…"
              />
              <p className="text-[11px] text-muted-foreground">
                {t("支持自动补全，回车或空格确认标签，退格移除最后一个。", "Autocomplete enabled; Enter/Space adds a tag, Backspace removes the last.")}
              </p>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => saveTagsMutation.mutate()} disabled={saveTagsMutation.isPending}>
                  <Save className="mr-1.5 h-3.5 w-3.5" />
                  {t("保存", "Save")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditingTags(false)} disabled={saveTagsMutation.isPending}>
                  {t("取消", "Cancel")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {tagGroups.primary.length === 0 && (
                  <span className="text-xs text-muted-foreground">{t("暂无自定义标签", "No tags yet")}</span>
                )}
                {tagGroups.primary.map((tag) => (
                  <TagChip key={tag} tag={tag} showCategory onClick={searchTag} />
                ))}
              </div>
              {tagGroups.system.length > 0 && (
                <details>
                  <summary className="cursor-pointer list-none select-none text-[11px] text-muted-foreground hover:text-foreground">
                    {t(`展开系统标签 · ${tagGroups.system.length}`, `System tags · ${tagGroups.system.length}`)}
                  </summary>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {tagGroups.system.map((tag) => (
                      <TagChip key={tag} tag={tag} size="xs" showCategory onClick={searchTag} />
                    ))}
                  </div>
                </details>
              )}
            </div>
          )}
        </section>

        {/* Source tags (if present) */}
        {asset.source_tags.length > 0 && (
          <section className="space-y-2">
            <h2 className="text-sm font-medium">{t("原平台标签", "Source Tags")}</h2>
            <div className="flex flex-wrap gap-1.5">
              {asset.source_tags.map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => searchTag(st)}
                  className="rounded-full border border-dashed border-cyan-500/35 bg-cyan-500/10 px-2 py-0.5 text-[11px] text-cyan-700 transition hover:border-cyan-500/60 hover:bg-cyan-500/15 dark:text-cyan-400"
                >
                  #{st}
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Collapsible 1: EXIF & AI Generation (only when present) */}
        {hasExifOrAI && (
          <Collapsible
            title={t("EXIF 与 AI 生成参数", "EXIF & AI Generation")}
            icon={aiGen ? <Cpu className="h-4 w-4" /> : <Camera className="h-4 w-4" />}
            badge={aiGen ? <Badge variant="primary">{aiGen.engine || "AI"}</Badge> : undefined}
            contentClassName="space-y-3"
          >
            {camera && (camera.make || camera.model) && (
              <MetaRow label={t("拍摄设备", "Camera")}>{`${camera.make || ""} ${camera.model || ""}`.trim()}</MetaRow>
            )}
            {gps && typeof gps.latitude === "number" && typeof gps.longitude === "number" && (
              <MetaRow label="GPS" mono>
                {gps.latitude.toFixed(5)}, {gps.longitude.toFixed(5)}
              </MetaRow>
            )}
            {aiGen?.prompt && <PromptBlock label="Prompt" text={aiGen.prompt} />}
            {aiGen?.negative_prompt && <PromptBlock label="Negative" text={aiGen.negative_prompt} muted />}
            {aiGen?.parameters && Object.keys(aiGen.parameters).length > 0 && (
              <div className="flex flex-wrap gap-1">
                {Object.entries(aiGen.parameters).map(([k, v]) => (
                  <span key={k} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10.5px]">
                    <span className="text-muted-foreground">{k}:</span> {v}
                  </span>
                ))}
              </div>
            )}
          </Collapsible>
        )}

        {/* Collapsible 2: Metadata Editor */}
        {canEdit && (
          <Collapsible
            title={t("元数据编辑", "Metadata Editor")}
            icon={<PencilLine className="h-4 w-4" />}
            contentClassName="space-y-3"
          >
            <Field label={t("标题", "Title")}>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label={t("画师 ID", "Artist ID")}>
                <Input value={artistId} onChange={(e) => setArtistId(e.target.value)} />
              </Field>
              <Field label={t("画师名", "Artist")}>
                <Input value={artistName} onChange={(e) => setArtistName(e.target.value)} />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field label={t("内容分级", "Rating")}>
                <SelectMenu
                  ariaLabel={t("内容分级", "Age rating")}
                  fullWidth
                  size="sm"
                  value={ageRating}
                  onValueChange={setAgeRating}
                  options={[
                    { value: "safe", label: "Safe" },
                    { value: "r18", label: "R-18" },
                    { value: "r18g", label: "R-18G" },
                  ]}
                />
              </Field>
              <Field label={t("可见性", "Visibility")}>
                <SelectMenu
                  ariaLabel={t("可见性", "Visibility")}
                  fullWidth
                  size="sm"
                  value={visibility}
                  onValueChange={setVisibility}
                  options={[
                    { value: "public", label: t("公开", "Public") },
                    { value: "private", label: t("私有", "Private") },
                  ]}
                />
              </Field>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {t("修改画师名会自动迁移对应的元数据分桶文件。", "Changing the artist automatically migrates the metadata bucket.")}
            </p>
            <Button size="sm" className="w-full" onClick={() => saveMetaMutation.mutate()} disabled={saveMetaMutation.isPending}>
              <Save className="mr-1.5 h-3.5 w-3.5" />
              {t("保存元数据", "Save Metadata")}
            </Button>
          </Collapsible>
        )}

        {/* Collapsible 3: Media & Transcode Tools */}
        {canTranscode && (
          <Collapsible
            title={t("媒体与转码工具", "Media Tools")}
            icon={<SlidersHorizontal className="h-4 w-4" />}
            badge={
              (jobsQuery.data?.length ?? 0) > 0 ? (
                <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                  {jobsQuery.data!.length}
                </span>
              ) : undefined
            }
            contentClassName="space-y-2.5"
          >
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <SelectMenu
                  ariaLabel={t("目标格式", "Target format")}
                  fullWidth
                  size="sm"
                  value={transcodeFmt}
                  onValueChange={(v) => setTranscodeFmt(v as "auto" | "avif" | "webp")}
                  options={[
                    { value: "auto", label: t("自动", "Auto") },
                    { value: "avif", label: "AVIF", disabled: Boolean(asset.is_animated || isVideo) },
                    { value: "webp", label: "WebP" },
                  ]}
                />
              </div>
              <Button size="sm" variant="outline" onClick={() => transcodeMutation.mutate()} disabled={transcodeMutation.isPending}>
                <Code2 className="mr-1.5 h-3.5 w-3.5" />
                {t("重新转码", "Retranscode")}
              </Button>
            </div>
            {(jobsQuery.data || []).slice(0, 3).map((job) => (
              <div key={job.id} className="flex items-center justify-between rounded-lg bg-muted/60 px-2.5 py-1.5 text-xs">
                <span className="font-mono text-[11px]">{job.target_format}</span>
                <Badge variant={job.status === "succeeded" ? "success" : job.status === "failed" ? "destructive" : "primary"}>
                  {job.status} {job.progress}%
                </Badge>
              </div>
            ))}
          </Collapsible>
        )}

        {/* Collapsible 4: Archive & Timestamps */}
        <Collapsible
          title={t("归档信息与时间轴", "Archive & Timestamps")}
          subtitle={formatDate(asset.ingested_at)}
          icon={<Clock className="h-4 w-4" />}
          contentClassName="space-y-3"
        >
          <div className="divide-y divide-border/50">
            <MetaRow label={t("存储策略", "Storage")}>{asset.storage_strategy || "local"}</MetaRow>
            {asset.uploader_username && <MetaRow label={t("上传者", "Uploader")}>{asset.uploader_username}</MetaRow>}
            <MetaRow label={t("分桶文件", "Metadata bucket")} mono>
              {asset.metadata_group_key}.json
            </MetaRow>
            <MetaRow label="MIME" mono>
              {asset.mime_type || "—"}
            </MetaRow>
          </div>
          <ol className="relative space-y-2 border-l border-border/80 pl-4 pt-1">
            <TimePoint label={t("原作发布", "Published")} value={asset.published_at} />
            <TimePoint label={t("EXIF 拍摄", "Captured")} value={asset.captured_at} />
            <TimePoint label={t("抓取时间", "Scraped")} value={asset.scraped_at} />
            <TimePoint label={t("上传时间", "Uploaded")} value={asset.uploaded_at} />
            <TimePoint label={t("入库时间", "Ingested")} value={asset.ingested_at} highlight />
          </ol>
        </Collapsible>

        {/* Collapsible: Share Links & Short Links */}
        {user && (
          <Collapsible
            title={t("分享与短链", "Share & Short Links")}
            icon={<Share2 className="h-4 w-4" />}
            badge={
              ((shareLinksQuery.data?.filter((l) => !l.revoked_at).length ?? 0) +
                (shortLinksQuery.data?.filter((l) => !l.revoked_at).length ?? 0)) > 0 ? (
                <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                  {(shareLinksQuery.data?.filter((l) => !l.revoked_at).length ?? 0) +
                    (shortLinksQuery.data?.filter((l) => !l.revoked_at).length ?? 0)}
                </span>
              ) : undefined
            }
            contentClassName="space-y-4"
          >
            <div className="space-y-2">
              <p className="text-xs font-medium">{t("公开分享页（可设密码 / 过期时间）", "Public Share Link")}</p>
              <div className="grid grid-cols-2 gap-2">
                <Input
                  type="password"
                  value={sharePassword}
                  onChange={(e) => setSharePassword(e.target.value)}
                  placeholder={t("密码（可选）", "Password (opt)")}
                />
                <Input
                  type="number"
                  min={0}
                  value={shareExpireDays}
                  onChange={(e) => setShareExpireDays(e.target.value)}
                  placeholder={t("有效天数（0=永久）", "Days (0=never)")}
                />
              </div>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min={0}
                  value={shareMaxUses}
                  onChange={(e) => setShareMaxUses(e.target.value)}
                  placeholder={t("次数上限（0=不限）", "Max uses (0=∞)")}
                  className="flex-1"
                />
                <Button
                  size="sm"
                  onClick={() => createShareMutation.mutate()}
                  disabled={createShareMutation.isPending}
                >
                  {t("生成分享链接", "Create Share")}
                </Button>
              </div>
              {createdShareUrl && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-primary/35 bg-primary/8 px-2.5 py-1.5 text-[11px]">
                  <span className="truncate font-mono text-foreground">{createdShareUrl}</span>
                  <CopyButton value={createdShareUrl} size="sm" variant="ghost" className="h-6 shrink-0 px-1.5" label="" copiedLabel="" />
                </div>
              )}
              {(shareLinksQuery.data || []).filter((l) => !l.revoked_at).map((l) => (
                <div key={l.id} className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-2.5 py-1.5 text-[11px]">
                  <div className="min-w-0 truncate">
                    <span className="inline-flex items-center gap-1 font-mono text-foreground">
                      {l.has_password && <Lock className="h-3 w-3 text-amber-500" />}
                      {l.token_prefix}…
                    </span>
                    <span className="ml-2 text-muted-foreground">
                      {l.access_count}{l.max_uses > 0 ? `/${l.max_uses}` : ""} {t("次", "views")}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => revokeShareMutation.mutate(l.id)}
                    className="shrink-0 text-[11px] text-destructive hover:underline"
                  >
                    {t("撤销", "Revoke")}
                  </button>
                </div>
              ))}
            </div>

            <div className="space-y-2 border-t border-border/70 pt-3">
              <p className="text-xs font-medium">{t("短链跳转 (/s/slug)", "Short Link (/s/slug)")}</p>
              <div className="flex items-center gap-2">
                <Input
                  value={shortSlug}
                  onChange={(e) => setShortSlug(e.target.value)}
                  placeholder={t("自定义短码（留空随机）", "Custom slug (optional)")}
                  className="flex-1"
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => createShortMutation.mutate()}
                  disabled={createShortMutation.isPending}
                >
                  {t("生成短链", "Create")}
                </Button>
              </div>
              {createdShortUrl && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-primary/35 bg-primary/8 px-2.5 py-1.5 text-[11px]">
                  <span className="truncate font-mono text-foreground">{createdShortUrl}</span>
                  <CopyButton value={createdShortUrl} size="sm" variant="ghost" className="h-6 shrink-0 px-1.5" label="" copiedLabel="" />
                </div>
              )}
              {(shortLinksQuery.data || []).filter((l) => !l.revoked_at).map((l) => {
                const fullUrl = `${origin}/s/${l.slug}`;
                return (
                  <div key={l.id} className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-2.5 py-1.5 text-[11px]">
                    <div className="min-w-0 truncate">
                      <a href={fullUrl} target="_blank" rel="noreferrer" className="font-mono text-primary hover:underline">
                        /s/{l.slug}
                      </a>
                      <span className="ml-2 text-muted-foreground">
                        {l.access_count} {t("次", "clicks")}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <CopyButton value={fullUrl} size="sm" variant="ghost" className="h-6 px-1" label="" copiedLabel="" />
                      <button
                        type="button"
                        onClick={() => revokeShortMutation.mutate(l.id)}
                        className="text-[11px] text-destructive hover:underline"
                      >
                        {t("撤销", "Revoke")}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </Collapsible>
        )}

        {/* Collapsible: Comments (optional module, disabled by default) */}
        {commentsEnabled && (
        <Collapsible
          title={t("评论", "Comments")}
          icon={<MessageSquare className="h-4 w-4" />}
          badge={
            (commentsQuery.data?.length ?? 0) > 0 ? (
              <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                {commentsQuery.data!.length}
              </span>
            ) : undefined
          }
          contentClassName="space-y-3"
        >
          <div className="space-y-2.5">
            {(commentsQuery.data || []).length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("还没有评论，来写下第一条吧。", "No comments yet.")}</p>
            ) : (
              (commentsQuery.data || []).map((c) => {
                const canDel = Boolean(user && (user.id === c.user_id || hasPermission(user, "admin")));
                return (
                  <div key={c.id} className="rounded-xl border border-border/70 bg-muted/35 p-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {c.avatar_url ? (
                          <img src={c.avatar_url} alt={c.display_name} className="h-5 w-5 rounded-full object-cover" />
                        ) : (
                          <span
                            className="ng-avatar h-5 w-5 text-[9px]"
                            style={{ ["--avatar-h" as string]: String(hashHue(c.username || c.display_name)) }}
                          >
                            {(c.display_name || c.username || "?").slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <span className="truncate font-medium text-foreground">{c.display_name || c.username}</span>
                        <span className="shrink-0 text-[10px] text-muted-foreground">{formatDate(c.created_at)}</span>
                      </div>
                      {canDel && (
                        <button
                          type="button"
                          onClick={() => deleteCommentMutation.mutate(c.id)}
                          className="shrink-0 text-[10.5px] text-muted-foreground hover:text-destructive"
                        >
                          {t("删除", "Delete")}
                        </button>
                      )}
                    </div>
                    <p className="mt-1.5 whitespace-pre-wrap break-words leading-relaxed text-foreground/90">
                      {c.content}
                    </p>
                  </div>
                );
              })
            )}
          </div>

          {user ? (
            <form
              className="space-y-2 border-t border-border/70 pt-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (commentText.trim()) addCommentMutation.mutate();
              }}
            >
              <textarea
                rows={2}
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                placeholder={t("写一条评论…", "Write a comment...")}
                className="ng-textarea text-xs"
              />
              <Button
                type="submit"
                size="sm"
                className="w-full"
                disabled={!commentText.trim() || addCommentMutation.isPending}
              >
                <Send className="mr-1.5 h-3.5 w-3.5" />
                {t("发表评论", "Post Comment")}
              </Button>
            </form>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              {t("登录后即可发表评论。", "Sign in to post a comment.")}
            </p>
          )}
        </Collapsible>
        )}

        {/* Collapsible 5: Developer & API Links */}
        <Collapsible
          title={t("开发者与 API 链接", "Developer Tools")}
          icon={<Link2 className="h-4 w-4" />}
          contentClassName="space-y-3"
        >
          <div className="divide-y divide-border/60 rounded-lg border border-border/80 bg-muted/35">
            {apiLinks.map((item) => (
              <div key={item.label} className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs">
                <div className="min-w-0">
                  <p className="font-medium">{item.label}</p>
                  <p className="truncate font-mono text-[10.5px] text-muted-foreground">{item.href}</p>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  {item.external && (
                    <a
                      href={item.href}
                      target="_blank"
                      rel="noreferrer"
                      className="ng-icon-btn h-6 w-6"
                      title={t("打开", "Open")}
                    >
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  <CopyButton
                    value={item.external ? `${origin}${item.href}` : item.href}
                    size="sm"
                    variant="ghost"
                    className="h-6 px-1.5"
                    label=""
                    copiedLabel=""
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="space-y-1.5 rounded-lg border border-border/80 bg-muted/35 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-medium">
                <Code2 className="h-3.5 w-3.5" />
                {t("调用示例", "API Snippet")}
              </span>
              <SelectMenu
                ariaLabel={t("示例语言", "Snippet language")}
                size="sm"
                align="end"
                value={exampleLang}
                onValueChange={(v) => setExampleLang(v as "curl" | "fetch" | "python")}
                options={[
                  { value: "curl", label: "curl" },
                  { value: "fetch", label: "fetch" },
                  { value: "python", label: "Python" },
                ]}
              />
            </div>
            <div className="flex items-start justify-between gap-1.5 rounded-md bg-background/70 p-2">
              <code className="min-w-0 break-all font-mono text-[10.5px] leading-relaxed">{snippets[exampleLang]}</code>
              <CopyButton value={snippets[exampleLang]} size="sm" variant="ghost" className="h-6 shrink-0 px-1.5" label="" copiedLabel="" />
            </div>
          </div>

          <div className="space-y-1 border-t border-border/70 pt-2.5 text-xs text-muted-foreground">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate">
                asset_key:{" "}
                <code className="rounded bg-muted px-1 py-0.5 text-[11px] text-foreground">{asset.asset_key}</code>
              </span>
              <CopyButton value={asset.asset_key} size="sm" variant="ghost" className="h-6 px-1.5" label="" copiedLabel="" />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="truncate">
                sha256:{" "}
                <code className="rounded bg-muted px-1 py-0.5 text-[11px] text-foreground">
                  {asset.file_sha256.slice(0, 16)}…
                </code>
              </span>
              <CopyButton value={asset.file_sha256} size="sm" variant="ghost" className="h-6 px-1.5" label="" copiedLabel="" />
            </div>
          </div>
        </Collapsible>

        <Button variant="ghost" size="sm" onClick={() => void assetQuery.refetch()} disabled={assetQuery.isFetching}>
          <RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", assetQuery.isFetching && "animate-spin")} />
          {t("刷新", "Refresh")}
        </Button>
      </aside>

      <ImageLightbox
        open={Boolean(lightboxAsset)}
        onClose={() => setLightboxAsset(null)}
        src={
          lightboxAsset
            ? fallbackKeys[lightboxAsset.asset_key]
              ? lightboxAsset.original_api_url
              : lightboxAsset.preview_api_url
            : ""
        }
        originalSrc={lightboxAsset?.original_api_url}
        alt={lightboxAsset?.title || lightboxAsset?.original_filename || displayTitle}
        width={lightboxAsset?.width}
        height={lightboxAsset?.height}
      />

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        variant="destructive"
        title={t("移入回收站？", "Move to trash?")}
        description={t("作品将被软删除，可在管理后台的回收站中恢复。", "The work is soft-deleted and can be restored from Admin → Trash.")}
        confirmLabel={t("移入回收站", "Move to trash")}
        cancelLabel={t("取消", "Cancel")}
        loading={deleteMutation.isPending}
        onConfirm={() => deleteMutation.mutate()}
      />
    </div>
  );
}

function orderIndex(cat: string): number {
  const idx = TAG_CATEGORY_ORDER.indexOf(cat);
  return idx === -1 ? TAG_CATEGORY_ORDER.length : idx;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function PromptBlock({ label, text, muted }: { label: string; text: string; muted?: boolean }) {
  return (
    <div className={muted ? "rounded-lg bg-muted/40 p-2.5" : "rounded-lg bg-muted/70 p-2.5"}>
      <div className="mb-1 flex items-center justify-between">
        <span className="ng-eyebrow">{label}</span>
        <CopyButton value={text} size="sm" variant="ghost" className="h-6 px-1.5" label="" copiedLabel="" />
      </div>
      <p className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed">{text}</p>
    </div>
  );
}

function TimePoint({ label, value, highlight }: { label: string; value?: string; highlight?: boolean }) {
  const formatted = formatDate(value);
  const empty = formatted === "—";
  return (
    <li className="relative flex items-center justify-between gap-2 text-xs">
      <span
        className={cn(
          "absolute -left-[21px] h-2 w-2 rounded-full ring-4 ring-card",
          empty ? "bg-border" : highlight ? "bg-primary" : "bg-muted-foreground/60"
        )}
      />
      <span className={empty ? "text-muted-foreground/60" : "text-muted-foreground"}>{label}</span>
      <span className={cn("ng-num", empty ? "text-muted-foreground/50" : "font-medium")}>{formatted}</span>
    </li>
  );
}

function formatDate(raw?: string) {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString(undefined, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function formatDuration(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function formatBytes(bytes: number) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}
