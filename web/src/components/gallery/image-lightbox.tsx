import { useCallback, useEffect, useState, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { Download, Maximize, X, ZoomIn, ZoomOut } from "lucide-react";
import { useI18n } from "@/components/providers/locale-provider";
import { cn } from "@/lib/utils";

/** Fullscreen image viewer: Esc / backdrop click closes, click image toggles fit ↔ actual size. */
export function ImageLightbox({
  open,
  onClose,
  src,
  originalSrc,
  alt,
  width,
  height,
}: {
  open: boolean;
  onClose: () => void;
  src: string;
  originalSrc?: string;
  alt: string;
  width?: number;
  height?: number;
}) {
  const { t } = useI18n();
  const [actualSize, setActualSize] = useState(false);
  const [useOriginal, setUseOriginal] = useState(false);

  const close = useCallback(() => {
    setActualSize(false);
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, close]);

  if (!open) return null;

  const shown = useOriginal && originalSrc ? originalSrc : src;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      className="fixed inset-0 z-[200] flex flex-col bg-black/90 backdrop-blur-md"
      style={{ animation: "ng-zoom-in 220ms cubic-bezier(.22,1,.36,1)" }}
      onClick={close}
    >
      <div className="flex items-center justify-between gap-3 px-4 py-3 text-white/85" onClick={(e) => e.stopPropagation()}>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{alt}</p>
          {width && height ? (
            <p className="ng-num text-[11px] text-white/55">
              {width} × {height}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          {originalSrc && !useOriginal && (
            <button
              type="button"
              onClick={() => setUseOriginal(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs hover:bg-white/10"
            >
              <Maximize className="h-3.5 w-3.5" />
              {t("加载原图", "Load original")}
            </button>
          )}
          <button
            type="button"
            onClick={() => setActualSize((v) => !v)}
            className="grid h-8 w-8 place-items-center rounded-lg hover:bg-white/10"
            title={actualSize ? t("适应屏幕", "Fit to screen") : t("实际大小", "Actual size")}
          >
            {actualSize ? <ZoomOut className="h-4 w-4" /> : <ZoomIn className="h-4 w-4" />}
          </button>
          {originalSrc && (
            <a
              href={originalSrc}
              target="_blank"
              rel="noreferrer"
              className="grid h-8 w-8 place-items-center rounded-lg hover:bg-white/10"
              title={t("下载原图", "Download original")}
            >
              <Download className="h-4 w-4" />
            </a>
          )}
          <button
            type="button"
            onClick={close}
            className="grid h-8 w-8 place-items-center rounded-lg hover:bg-white/10"
            title={t("关闭 (Esc)", "Close (Esc)")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
      <div
        className={cn(
          "flex min-h-0 flex-1 p-4 pt-0",
          actualSize ? "items-start justify-start overflow-auto" : "items-center justify-center overflow-hidden"
        )}
      >
        <img
          src={shown}
          alt={alt}
          onClick={(e) => {
            e.stopPropagation();
            setActualSize((v) => !v);
          }}
          className={cn(
            "select-none rounded-md shadow-2xl",
            actualSize ? "m-auto max-w-none cursor-zoom-out" : "max-h-full max-w-full cursor-zoom-in object-contain"
          )}
        />
      </div>
    </div>,
    document.body
  ) as unknown as ReactElement;
}
