import { useState, type PointerEvent } from "react";
import { Link } from "@tanstack/react-router";
import { Check, FileText, Film, ImageOff, Layers } from "lucide-react";
import { TagChip } from "@/components/ui/tag-chip";
import type { AssetView } from "@/lib/types";
import { hashHue } from "@/lib/tag-style";
import { cn, getTextFormatBadge, isHiddenTag, isTechnicalTag, isTextAsset, isVideoAsset } from "@/lib/utils";

const PLACEHOLDER_RATIO = 1.4;
const MAX_RATIO = 2.4;
const MIN_RATIO = 0.42;

function displayRatio(asset: AssetView): number {
  if (!asset.width || !asset.height) return PLACEHOLDER_RATIO;
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, asset.height / asset.width));
}

export function AssetCard({
  asset,
  fitMode,
  activeTags = [],
  onTagClick,
  groupCount,
  selectionMode = false,
  selected = false,
  onToggleSelect,
}: {
  asset: AssetView;
  fitMode: "fill" | "fit";
  activeTags?: string[];
  onTagClick?: (tag: string) => void;
  groupCount?: number;
  selectionMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (assetKey: string) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);

  const paddingTop = `${(displayRatio(asset) * 100).toFixed(2)}%`;
  const previewTags = (asset.derived_tags || [])
    .filter((tag) => !isHiddenTag(tag) && !isTechnicalTag(tag) && !tag.startsWith("artist:") && !tag.startsWith("meta:"))
    .slice(0, 3);
  const artist = asset.artist_name || asset.uploader_username || "";
  const title = asset.title || asset.original_filename || asset.asset_key;
  const rating = (asset.age_rating || "safe").toLowerCase();
  const isText = isTextAsset(asset);
  const isVideo = !isText && isVideoAsset(asset);
  const textExtra = (asset.extra || {}) as Record<string, unknown>;
  const textExcerpt = typeof textExtra.text_excerpt === "string" ? textExtra.text_excerpt : "";
  const textChars = typeof textExtra.text_char_count === "number" ? textExtra.text_char_count : undefined;
  const textLines = typeof textExtra.text_line_count === "number" ? textExtra.text_line_count : undefined;

  const handleTiltMove = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const px = (event.clientX - rect.left) / rect.width;
    const py = (event.clientY - rect.top) / rect.height;
    el.dataset.tilting = "true";
    el.style.setProperty("--nya-rx", `${((0.5 - py) * 9).toFixed(2)}deg`);
    el.style.setProperty("--nya-ry", `${((px - 0.5) * 9).toFixed(2)}deg`);
    el.style.setProperty("--nya-gx", `${(px * 100).toFixed(1)}%`);
    el.style.setProperty("--nya-gy", `${(py * 100).toFixed(1)}%`);
    el.style.setProperty("--nya-glare", "0.8");
    el.style.setProperty("--nya-lift", "-4px");
    el.style.setProperty("--nya-scale", "1.012");
  };

  const handleTiltLeave = (event: PointerEvent<HTMLElement>) => {
    const el = event.currentTarget;
    delete el.dataset.tilting;
    el.style.setProperty("--nya-rx", "0deg");
    el.style.setProperty("--nya-ry", "0deg");
    el.style.setProperty("--nya-glare", "0");
    el.style.setProperty("--nya-lift", "0px");
    el.style.setProperty("--nya-scale", "1");
  };

  return (
    <article
      onPointerMove={handleTiltMove}
      onPointerLeave={handleTiltLeave}
      onPointerCancel={handleTiltLeave}
      className={cn(
        "nya-tilt-3d ng-card group relative overflow-hidden",
        selectionMode && "cursor-pointer",
        selected && "ring-2 ring-primary ring-offset-2 ring-offset-background"
      )}
    >
      {selectionMode && (
        <button
          type="button"
          aria-label={selected ? "取消选择" : "选择此作品"}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onToggleSelect?.(asset.asset_key);
          }}
          className={cn(
            "absolute right-2.5 top-2.5 z-20 grid h-6 w-6 place-items-center rounded-md border shadow-sm transition-colors",
            selected
              ? "border-primary bg-primary text-primary-foreground"
              : "border-white/70 bg-black/45 text-white hover:bg-black/65"
          )}
        >
          {selected && <Check className="h-3.5 w-3.5 stroke-[2.75]" />}
        </button>
      )}
      <Link
        to="/asset/$key"
        params={{ key: asset.asset_key }}
        onClick={(e) => {
          if (selectionMode) {
            e.preventDefault();
            onToggleSelect?.(asset.asset_key);
          }
        }}
        className="block cursor-pointer select-none focus-ring rounded-[inherit]"
      >
        {isText ? (
          <div className="relative flex min-h-[11.5rem] flex-col justify-between overflow-hidden border-b border-border/60 bg-gradient-to-br from-card via-card to-muted/55 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">
                <span className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-primary">
                  <FileText className="h-2.5 w-2.5" />
                  {getTextFormatBadge(asset)}
                </span>
                {rating !== "safe" && (
                  <span
                    className="ng-badge"
                    style={{ background: rating === "r18g" ? "hsl(0 72% 38% / .85)" : "hsl(350 82% 52% / .85)" }}
                  >
                    {rating === "r18g" ? "R-18G" : "R-18"}
                  </span>
                )}
                {asset.is_ai_generated && <span className="ng-badge">AI</span>}
              </div>
              {textChars !== undefined && (
                <span className="ng-num font-mono text-[10px] text-muted-foreground">
                  {textChars}字{textLines ? ` · ${textLines}行` : ""}
                </span>
              )}
            </div>

            <div className="relative mt-2.5 flex-1">
              <p className="line-clamp-6 whitespace-pre-line text-xs leading-relaxed text-foreground/80">
                {textExcerpt || asset.original_filename || asset.asset_key}
              </p>
              {textExcerpt.length > 140 && (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-card/95 to-transparent" />
              )}
            </div>
          </div>
        ) : (
        <div className="relative w-full overflow-hidden bg-muted" style={{ paddingTop }}>
          {!error ? (
            <img
              ref={(node) => {
                if (node && node.complete && node.naturalWidth > 0 && !loaded) {
                  setLoaded(true);
                }
              }}
              src={asset.thumb_api_url}
              alt={title}
              draggable={false}
              loading="lazy"
              decoding="async"
              onLoad={() => setLoaded(true)}
              onError={() => setError(true)}
              className={cn(
                "absolute inset-0 h-full w-full transition-[opacity,transform,filter] duration-700 ease-[cubic-bezier(.22,1,.36,1)] group-hover:scale-[1.035]",
                fitMode === "fit" ? "object-contain" : "object-cover",
                loaded ? "scale-100 opacity-100 blur-0" : "scale-[1.04] opacity-0 blur-sm"
              )}
            />
          ) : isVideo ? (
            <video
              src={asset.original_api_url}
              muted
              playsInline
              preload="metadata"
              className={cn(
                "absolute inset-0 h-full w-full",
                fitMode === "fit" ? "object-contain bg-black" : "object-cover"
              )}
            />
          ) : (
            <div className="absolute inset-0 grid place-items-center text-muted-foreground">
              <ImageOff className="h-6 w-6" />
            </div>
          )}
          {!loaded && !error && <div className="skeleton absolute inset-0" />}

          {/* Top-left status badges */}
          <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap gap-1">
            {rating !== "safe" && (
              <span
                className="ng-badge"
                style={{ background: rating === "r18g" ? "hsl(0 72% 38% / .85)" : "hsl(350 82% 52% / .85)" }}
              >
                {rating === "r18g" ? "R-18G" : "R-18"}
              </span>
            )}
            {isVideo ? (
              <span className="ng-badge gap-1">
                <Film className="h-2.5 w-2.5" />
                VIDEO
              </span>
            ) : (
              asset.is_animated && <span className="ng-badge">GIF</span>
            )}
            {asset.is_ai_generated && <span className="ng-badge">AI</span>}
            {asset.extra && "duplicate_of" in asset.extra && (
              <span className="ng-badge" style={{ background: "hsl(38 92% 45% / .85)" }}>
                DUP
              </span>
            )}
          </div>

          {groupCount && groupCount > 1 ? (
            <span className="ng-badge pointer-events-none absolute right-2 top-2 gap-1 normal-case">
              <Layers className="h-3 w-3" />
              {groupCount}
            </span>
          ) : null}

          {/* Hover dimension hint */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-end bg-gradient-to-t from-black/45 to-transparent p-2 opacity-0 transition-opacity duration-300 group-hover:opacity-100">
            {asset.width && asset.height ? (
              <span className="ng-num rounded-md bg-black/35 px-1.5 py-0.5 text-[10px] font-medium text-white/90 backdrop-blur-sm">
                {asset.width}×{asset.height}
              </span>
            ) : null}
          </div>
        </div>
        )}

        <div className="px-3 pb-1 pt-2.5">
          <p className="truncate text-[13px] font-medium leading-snug text-foreground/90" title={title}>
            {title}
          </p>
          {artist && (
            <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted-foreground">
              <span
                className="ng-avatar h-4 w-4 text-[9px]"
                style={{ ["--avatar-h" as string]: String(hashHue(artist)) }}
                aria-hidden
              >
                {artist.slice(0, 1).toUpperCase()}
              </span>
              <span className="truncate">{artist}</span>
            </div>
          )}
        </div>
      </Link>

      {previewTags.length > 0 ? (
        <div className="flex flex-wrap gap-1 px-3 pb-3 pt-1.5">
          {previewTags.map((tag) => (
            <TagChip key={tag} tag={tag} size="xs" active={activeTags.includes(tag)} onClick={onTagClick} />
          ))}
        </div>
      ) : (
        <div className="h-2.5" />
      )}
    </article>
  );
}

export function AssetCardSkeleton({ ratio = PLACEHOLDER_RATIO }: { ratio?: number }) {
  return (
    <div className="ng-card overflow-hidden">
      <div className="skeleton" style={{ paddingTop: `${ratio * 100}%` }} />
      <div className="space-y-2 px-3 pb-3 pt-2.5">
        <div className="skeleton h-3 w-3/5 rounded" />
        <div className="skeleton h-2.5 w-2/5 rounded" />
      </div>
    </div>
  );
}
