"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";
import { fileUrl } from "@/lib/api";
import { useI18n } from "@/components/providers/locale-provider";
import type { Asset } from "@/lib/types";
import { cn } from "@/lib/utils";

interface ImageLightboxProps {
  pages: Asset[];
  index: number | null;
  onIndexChange: (index: number | null) => void;
}

export function ImageLightbox({ pages, index, onIndexChange }: ImageLightboxProps) {
  const { t } = useI18n();
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [dragOrigin, setDragOrigin] = useState({ x: 0, y: 0 });

  const open = index !== null && index >= 0 && index < pages.length;
  const current = open ? pages[index] : null;
  const hasMultiple = pages.length > 1;

  const resetView = useCallback(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, []);

  const close = useCallback(() => {
    resetView();
    onIndexChange(null);
  }, [onIndexChange, resetView]);

  const step = useCallback(
    (delta: number) => {
      if (!open || !hasMultiple) return;
      resetView();
      onIndexChange((index + delta + pages.length) % pages.length);
    },
    [hasMultiple, index, onIndexChange, open, pages.length, resetView]
  );

  const zoomBy = useCallback((delta: number) => {
    setScale((prev) => {
      const next = Math.min(3.5, Math.max(1, Math.round((prev + delta) * 100) / 100));
      if (next === 1) setOffset({ x: 0, y: 0 });
      return next;
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
      else if (event.key === "ArrowLeft") step(-1);
      else if (event.key === "ArrowRight") step(1);
      else if (event.key === "+" || event.key === "=") zoomBy(0.5);
      else if (event.key === "-") zoomBy(-0.5);
      else if (event.key === "0") resetView();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [close, open, resetView, step, zoomBy]);

  if (!open || !current) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={current.title || current.asset_key}
      className="fixed inset-0 z-50 flex flex-col bg-slate-950/88 text-white backdrop-blur-md animate-fade-in"
      onWheel={(event) => {
        if (event.ctrlKey || Math.abs(event.deltaY) > 0) {
          event.preventDefault();
          zoomBy(event.deltaY < 0 ? 0.35 : -0.35);
        }
      }}
    >
      <div className="z-20 flex items-center justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2 text-xs text-white/80">
          {hasMultiple && (
            <span className="rounded-full bg-white/15 px-2.5 py-0.5 font-medium text-white">
              P{index + 1} / {pages.length}
            </span>
          )}
          <span className="truncate font-medium text-white">
            {current.original_filename || current.title || current.asset_key}
          </span>
          {current.width && current.height && (
            <span className="hidden shrink-0 text-white/60 sm:inline">
              {current.width}×{current.height}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1 rounded-full border border-white/15 bg-black/45 p-1 backdrop-blur-md">
          <button
            type="button"
            onClick={() => zoomBy(-0.5)}
            disabled={scale <= 1}
            aria-label={t("pages.asset.zoomOut")}
            className="grid h-8 w-8 place-items-center rounded-full text-white/85 transition-colors hover:bg-white/15 hover:text-white disabled:opacity-40"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <span className="min-w-11 text-center text-xs font-medium tabular-nums">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => zoomBy(0.5)}
            disabled={scale >= 3.5}
            aria-label={t("pages.asset.zoomIn")}
            className="grid h-8 w-8 place-items-center rounded-full text-white/85 transition-colors hover:bg-white/15 hover:text-white disabled:opacity-40"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          {scale > 1 && (
            <button
              type="button"
              onClick={resetView}
              aria-label={t("pages.asset.resetZoom")}
              className="grid h-8 w-8 place-items-center rounded-full text-white/85 transition-colors hover:bg-white/15 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}
          <span className="mx-0.5 h-4 w-px bg-white/15" />
          <button
            type="button"
            onClick={close}
            aria-label={t("common.close")}
            className="grid h-8 w-8 place-items-center rounded-full text-white/85 transition-colors hover:bg-white/15 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div
        className="relative flex flex-1 items-center justify-center overflow-hidden p-4 select-none"
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
        onPointerMove={(event) => {
          if (!dragging || scale <= 1) return;
          setOffset({
            x: event.clientX - dragOrigin.x,
            y: event.clientY - dragOrigin.y,
          });
        }}
        onPointerUp={() => setDragging(false)}
        onPointerLeave={() => setDragging(false)}
      >
        {hasMultiple && (
          <>
            <button
              type="button"
              aria-label={t("pages.asset.prevPage")}
              onClick={(event) => {
                event.stopPropagation();
                step(-1);
              }}
              className="absolute left-3 top-1/2 z-20 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full border border-white/15 bg-black/45 text-white/90 backdrop-blur-md transition-all hover:scale-105 hover:bg-black/65 active:scale-95"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              aria-label={t("pages.asset.nextPage")}
              onClick={(event) => {
                event.stopPropagation();
                step(1);
              }}
              className="absolute right-3 top-1/2 z-20 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full border border-white/15 bg-black/45 text-white/90 backdrop-blur-md transition-all hover:scale-105 hover:bg-black/65 active:scale-95"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </>
        )}

        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          key={current.asset_key}
          src={fileUrl.preview(current.asset_key)}
          alt={current.title || current.asset_key}
          draggable={false}
          onPointerDown={(event) => {
            if (scale <= 1) return;
            event.preventDefault();
            setDragging(true);
            setDragOrigin({ x: event.clientX - offset.x, y: event.clientY - offset.y });
          }}
          onClick={(event) => {
            event.stopPropagation();
            if (dragging) return;
            if (scale > 1) resetView();
            else setScale(2);
          }}
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
          }}
          className={cn(
            "animate-scale-in max-h-[calc(100dvh-5.5rem)] max-w-[calc(100vw-3rem)] rounded-lg object-contain shadow-2xl",
            dragging ? "cursor-grabbing transition-none" : "transition-transform duration-200 ease-[cubic-bezier(.22,1,.36,1)]",
            scale > 1 ? "cursor-grab" : "cursor-zoom-in"
          )}
        />
      </div>
    </div>
  );
}
