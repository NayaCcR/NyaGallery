"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, EyeOff, Heart, ImageOff, MessageCircle, Play, Repeat2, ShieldAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useContentPreferences } from "@/components/providers/content-preferences-provider";
import { useI18n } from "@/components/providers/locale-provider";
import type { Post, PostAttachment } from "@/lib/types";
import { cn, formatDateTime, formatNumber, isAnimatedGifMedia, isVideoMedia, truncate } from "@/lib/utils";

const MAX_VISIBLE_ATTACHMENTS = 4;
const REDUNDANT_NSFW_CW_RE = /^(r-?18g?|nsfw)$/i;

function isExternalUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

function looksLikeVideoUrl(url: string): boolean {
  const clean = url.split(/[?#]/, 1)[0].toLowerCase();
  return /\.(mp4|webm|mov|m4v|ogv)$/.test(clean) || /\/original$/.test(clean);
}

function dedupeUrls(urls: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of urls) {
    const value = (raw ?? "").trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

export function PostCard({ post }: { post: Post }) {
  const { locale, t } = useI18n();
  const { showSensitive } = useContentPreferences();
  const [revealed, setRevealed] = useState(false);

  const rating = (post.age_rating ?? "").trim().toLowerCase();
  const isSensitivePost = Boolean(
    post.is_sensitive ||
      rating === "r18" ||
      rating === "r18g" ||
      post.attachments.some((item) => item.is_sensitive)
  );
  const ratingBadge =
    rating === "r18g"
      ? "R-18G"
      : rating === "r18"
        ? "R-18"
        : isSensitivePost
          ? t("pages.posts.nsfwBadge")
          : null;

  const rawCw = (post.content_warning ?? "").trim();
  const effectiveCw =
    rawCw && !(isSensitivePost && REDUNDANT_NSFW_CW_RE.test(rawCw)) ? rawCw : "";

  const gatedBySensitive = isSensitivePost && !showSensitive;
  const needsGate = Boolean(effectiveCw) || gatedBySensitive;
  const hidden = needsGate && !revealed;

  const replies = post.metrics.replies ?? 0;
  const reposts = post.metrics.reposts ?? 0;
  const likes = post.metrics.likes ?? 0;
  const xMediaTypes = Array.isArray(post.extra?.x_media_types)
    ? (post.extra.x_media_types as string[])
    : [];
  const postHasGifOnly = xMediaTypes.length > 0 && xMediaTypes.every((type) => isAnimatedGifMedia(type));

  return (
    <article className="rounded-xl border border-border bg-card p-4 shadow-sm transition-shadow hover:shadow-md">
      <header className="flex items-start gap-3">
        <PostAvatar post={post} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate text-sm font-medium">{post.author_name || post.author_handle || post.author_id}</span>
            {post.author_handle && (
              <span className="truncate text-xs text-muted-foreground">@{truncate(post.author_handle, 32)}</span>
            )}
            <Badge variant="outline" className="shrink-0">{sourceLabel(post.source, t)}</Badge>
            {ratingBadge && (
              <Badge
                variant="outline"
                className="shrink-0 border-rose-500/45 bg-rose-500/10 text-rose-600 dark:text-rose-300"
              >
                {ratingBadge}
              </Badge>
            )}
          </div>
          {post.posted_at && (
            <time className="mt-0.5 block text-xs text-muted-foreground" dateTime={post.posted_at} title={post.posted_at}>
              {formatPostedAt(post.posted_at)}
            </time>
          )}
        </div>
        {post.source_url && (
          <a
            href={post.source_url}
            target="_blank"
            rel="noreferrer"
            aria-label={t("pages.posts.viewSource")}
            title={t("pages.posts.viewSource")}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-md border border-border bg-muted/35 text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary"
          >
            <ExternalLink className="h-4 w-4" />
          </a>
        )}
      </header>

      {needsGate && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/35 px-3 py-2">
          <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {effectiveCw || ratingBadge || t("pages.posts.nsfwBadge")}
          </span>
          <Button variant="outline" size="sm" onClick={() => setRevealed((value) => !value)}>
            {revealed ? t("pages.posts.hideContent") : t("pages.posts.showContent")}
          </Button>
        </div>
      )}

      {!hidden && (
        <>
          {post.content && (
            <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6">{post.content}</p>
          )}
          {post.attachments.length > 0 && (
            <PostAttachments
              attachments={post.attachments}
              showSensitive={showSensitive}
              fallbackGif={postHasGifOnly}
            />
          )}
        </>
      )}

      {post.tags.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1">
          {post.tags.map((tag) => (
            <span
              key={tag}
              className="max-w-full truncate rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] text-muted-foreground"
              title={tag}
            >
              #{tag}
            </span>
          ))}
        </div>
      )}

      <footer className="mt-3 flex flex-wrap items-center gap-4 border-t border-border pt-3 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5" title={t("pages.posts.metrics.replies")}>
          <MessageCircle className="h-3.5 w-3.5" />
          {formatNumber(replies)}
        </span>
        <span className="inline-flex items-center gap-1.5" title={t("pages.posts.metrics.reposts")}>
          <Repeat2 className="h-3.5 w-3.5" />
          {formatNumber(reposts)}
        </span>
        <span className="inline-flex items-center gap-1.5" title={t("pages.posts.metrics.likes")}>
          <Heart className="h-3.5 w-3.5" />
          {formatNumber(likes)}
        </span>
        {post.attachment_count > 0 && (
          <span>{t("pages.posts.attachments", { count: post.attachment_count })}</span>
        )}
        {post.crawl_time && (
          <span className="ml-auto text-muted-foreground" title={post.crawl_time}>
            {t("pages.posts.addedAt", { time: formatDateTime(post.crawl_time, locale) })}
          </span>
        )}
        {post.source_url && (
          <a
            href={post.source_url}
            target="_blank"
            rel="noreferrer"
            className={cn(
              "inline-flex items-center gap-1 underline-offset-4 transition-colors hover:text-foreground hover:underline",
              !post.crawl_time && "ml-auto"
            )}
          >
            {t("pages.posts.viewSource")}
            <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </footer>
    </article>
  );
}

export function PostCardSkeleton() {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="flex items-center gap-3">
        <div className="h-10 w-10 rounded-full skeleton" />
        <div className="flex-1 space-y-1.5">
          <div className="h-3 w-1/4 rounded skeleton" />
          <div className="h-3 w-1/6 rounded skeleton" />
        </div>
      </div>
      <div className="mt-3 space-y-1.5">
        <div className="h-3 w-full rounded skeleton" />
        <div className="h-3 w-4/5 rounded skeleton" />
      </div>
      <div className="mt-3 h-40 rounded-lg skeleton" />
    </div>
  );
}

function PostAvatar({ post }: { post: Post }) {
  const [error, setError] = useState(false);
  const name = post.author_name || post.author_handle || post.author_id;
  if (post.author_avatar_url && !error) {
    return (
      <img
        src={post.author_avatar_url}
        alt={name}
        loading="lazy"
        decoding="async"
        referrerPolicy={isExternalUrl(post.author_avatar_url) ? "no-referrer" : undefined}
        onError={() => setError(true)}
        className="h-10 w-10 shrink-0 rounded-full object-cover"
      />
    );
  }
  return (
    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-muted text-sm font-medium text-muted-foreground">
      {initials(name)}
    </span>
  );
}

function PostAttachments({
  attachments,
  showSensitive,
  fallbackGif,
}: {
  attachments: PostAttachment[];
  showSensitive: boolean;
  fallbackGif: boolean;
}) {
  const visible = attachments.slice(0, MAX_VISIBLE_ATTACHMENTS);
  const overflow = attachments.length - visible.length;
  const single = visible.length === 1;

  return (
    <div
      className={cn(
        "mt-3 grid gap-1.5",
        single ? "grid-cols-1" : "grid-cols-2",
        visible.length === 3 && "grid-rows-2"
      )}
    >
      {visible.map((attachment, index) => (
        <PostAttachmentTile
          key={`${attachment.position}:${attachment.asset_key ?? attachment.remote_url}`}
          attachment={attachment}
          showSensitive={showSensitive}
          fallbackGif={fallbackGif}
          className={cn(
            single ? "aspect-[16/10] max-h-[26rem]" : "aspect-square",
            visible.length === 3 && index === 0 && "row-span-2 aspect-auto"
          )}
          overflow={overflow > 0 && index === visible.length - 1 ? overflow : 0}
        />
      ))}
    </div>
  );
}

function PostAttachmentTile({
  attachment,
  showSensitive,
  fallbackGif,
  className,
  overflow,
}: {
  attachment: PostAttachment;
  showSensitive: boolean;
  fallbackGif: boolean;
  className?: string;
  overflow: number;
}) {
  const { t } = useI18n();
  const isVideo = isVideoMedia(attachment.mime_type);
  const isGif = isAnimatedGifMedia(attachment.source_type) || (isVideo && fallbackGif);

  const imageCandidates = useMemo(() => {
    const raw = isVideo
      ? [attachment.thumb_url, attachment.preview_url, attachment.thumbnail_url]
      : [attachment.thumb_url, attachment.preview_url, attachment.thumbnail_url, attachment.remote_url];
    return dedupeUrls(raw).filter((url) => !looksLikeVideoUrl(url));
  }, [attachment.preview_url, attachment.remote_url, attachment.thumb_url, attachment.thumbnail_url, isVideo]);

  const videoCandidates = useMemo(() => {
    if (!isVideo) return [];
    const localOriginal =
      attachment.asset_key && attachment.asset_available
        ? attachment.original_url || `/api/assets/${encodeURIComponent(attachment.asset_key)}/original`
        : null;
    const raw = dedupeUrls([localOriginal, attachment.remote_url]);
    return isGif ? raw : raw.map((url) => (url.includes("#") ? url : `${url}#t=0.1`));
  }, [attachment.asset_available, attachment.asset_key, attachment.original_url, attachment.remote_url, isGif, isVideo]);

  const preferVideoFirst = isVideo && (isGif || imageCandidates.length === 0) && videoCandidates.length > 0;
  const [mode, setMode] = useState<"image" | "video" | "failed">(
    preferVideoFirst ? "video" : imageCandidates.length > 0 ? "image" : videoCandidates.length > 0 ? "video" : "failed"
  );
  const [imgIdx, setImgIdx] = useState(0);
  const [vidIdx, setVidIdx] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [mediaRevealed, setMediaRevealed] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);

  const currentImgSrc = mode === "image" ? imageCandidates[imgIdx] ?? "" : "";
  const currentVidSrc = mode === "video" ? videoCandidates[vidIdx] ?? "" : "";
  const posterSrc = imageCandidates[0] || undefined;
  const alt = attachment.description || attachment.asset_key || "";
  const blurSensitive = attachment.is_sensitive && !showSensitive && !mediaRevealed;

  useEffect(() => {
    if (mode === "image" && imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
      setLoaded(true);
    }
  }, [mode, currentImgSrc]);

  function handleImageError() {
    setLoaded(false);
    if (imgIdx + 1 < imageCandidates.length) {
      setImgIdx((value) => value + 1);
      return;
    }
    if (isVideo && videoCandidates.length > 0 && !preferVideoFirst) {
      setMode("video");
      setVidIdx(0);
      return;
    }
    setMode("failed");
  }

  function handleVideoError() {
    setLoaded(false);
    if (vidIdx + 1 < videoCandidates.length) {
      setVidIdx((value) => value + 1);
      return;
    }
    if (preferVideoFirst && imageCandidates.length > 0) {
      setMode("image");
      setImgIdx(0);
      return;
    }
    setMode("failed");
  }

  const body = (
    <div className={cn("relative overflow-hidden rounded-lg bg-muted", className)}>
      {mode === "video" && currentVidSrc ? (
        <video
          key={currentVidSrc}
          src={currentVidSrc}
          poster={posterSrc}
          autoPlay={isGif}
          loop={isGif}
          muted
          playsInline
          preload={isGif ? "auto" : "metadata"}
          onLoadedData={() => setLoaded(true)}
          onError={handleVideoError}
          className={cn(
            "absolute inset-0 h-full w-full object-cover transition-all duration-500",
            loaded ? "opacity-100" : "opacity-0",
            blurSensitive && "scale-110 blur-2xl"
          )}
        />
      ) : mode === "image" && currentImgSrc ? (
        <img
          ref={imgRef}
          key={currentImgSrc}
          src={currentImgSrc}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy={isExternalUrl(currentImgSrc) ? "no-referrer" : undefined}
          onLoad={() => setLoaded(true)}
          onError={handleImageError}
          className={cn(
            "absolute inset-0 h-full w-full object-cover transition-all duration-500",
            loaded ? "opacity-100" : "opacity-0",
            blurSensitive && "scale-110 blur-2xl"
          )}
        />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-3 text-center text-muted-foreground">
          <ImageOff className="h-6 w-6 opacity-70" />
          <span className="text-[11px]">{t("pages.posts.mediaUnavailable")}</span>
        </div>
      )}

      {mode !== "failed" && !loaded && <div className="absolute inset-0 skeleton" />}

      {blurSensitive && (
        <button
          type="button"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setMediaRevealed(true);
          }}
          className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1.5 bg-black/45 px-3 text-center text-white backdrop-blur-md transition-colors hover:bg-black/55"
        >
          <EyeOff className="h-5 w-5" />
          <span className="text-xs font-medium">{t("pages.posts.revealSensitiveMedia")}</span>
        </button>
      )}

      {isVideo && !isGif && mode !== "failed" && !blurSensitive && overflow === 0 && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <span className="grid h-11 w-11 place-items-center rounded-full bg-black/55 text-white shadow-lg backdrop-blur-sm">
            <Play className="h-4 w-4 translate-x-[1px] fill-current" />
          </span>
        </div>
      )}

      {isGif && mode !== "failed" && !blurSensitive && overflow === 0 && (
        <div className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-white backdrop-blur-sm">
          GIF
        </div>
      )}

      {attachment.is_sensitive && !blurSensitive && mode !== "failed" && (
        <div className="pointer-events-none absolute right-1.5 top-1.5 rounded bg-rose-600/80 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-white backdrop-blur-sm">
          {t("pages.posts.nsfwBadge")}
        </div>
      )}

      {overflow > 0 && (
        <div className="absolute inset-0 grid place-items-center bg-black/55 text-sm font-medium text-white">
          +{overflow}
        </div>
      )}
    </div>
  );

  if (attachment.asset_key && attachment.asset_available) {
    return (
      <Link href={`/asset/${encodeURIComponent(attachment.asset_key)}`} prefetch={false} className="block">
        {body}
      </Link>
    );
  }
  if (attachment.remote_url) {
    return (
      <a href={attachment.remote_url} target="_blank" rel="noreferrer" className="block">
        {body}
      </a>
    );
  }
  return body;
}

function initials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  return Array.from(trimmed)[0].toUpperCase();
}

function sourceLabel(source: string, t: (key: string) => string): string {
  const label = t(`pages.posts.sources.${source}`);
  return label === `pages.posts.sources.${source}` ? source : label;
}

function formatPostedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}
