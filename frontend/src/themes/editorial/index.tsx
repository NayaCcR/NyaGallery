"use client";

import Link from "next/link";
import { ImageOff, Play } from "lucide-react";
import { BrandLogo } from "@/components/layout/brand-logo";
import { MobileDrawer } from "@/components/layout/mobile-drawer";
import { ShellActions } from "@/components/layout/shell-actions";
import { ShellFooter } from "@/components/layout/shell-parts";
import { fileUrl } from "@/lib/api";
import { cn, isAnimatedGifMedia, isVideoMedia, truncate } from "@/lib/utils";
import type { ShellModel } from "@/components/layout/shell-model";
import { THEME_API_VERSION, type ThemePackage } from "@/themes/types";

/** Minimal editorial full-shell replacement demonstrating build-time & runtime theme swap. */
function EditorialShell({ model, children }: { model: ShellModel; children: React.ReactNode }) {
  const primaryItems = model.groups.flatMap((group) => group.items);
  return (
    <div className="editorial-shell flex min-h-screen flex-col bg-background text-foreground">
      <header className="sticky top-0 z-40 border-b border-border/60 bg-background/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 px-5">
          <div className="flex items-center gap-6">
            <BrandLogo branding={model.branding} variant="topbar" className="shrink-0" />
            <nav className="scrollbar-none hidden items-center gap-4 overflow-x-auto md:flex">
              {primaryItems.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    "whitespace-nowrap border-b-2 py-4 text-xs font-medium tracking-wide transition-colors",
                    item.active
                      ? "border-foreground text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  )}
                >
                  {item.label}
                </Link>
              ))}
            </nav>
          </div>
          <div className="flex items-center gap-1">
            <div className="hidden items-center md:flex">
              <ShellActions layout={model.layout} switchable={false} onChangeLayout={model.onChangeLayout} />
            </div>
            <div className="flex items-center md:hidden">
              <ShellActions
                layout={model.layout}
                switchable={false}
                onChangeLayout={model.onChangeLayout}
                mobile
                mobileOpen={model.mobileOpen}
                onToggleMobile={model.onToggleMobile}
              />
            </div>
          </div>
        </div>
        {model.showAdminSubnav && model.adminItems.length > 0 && (
          <div className="hidden border-t border-border/40 bg-muted/20 md:block">
            <nav className="scrollbar-none mx-auto flex h-10 max-w-7xl items-center gap-3 overflow-x-auto px-5">
              {model.adminItems.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    "whitespace-nowrap text-[11px] font-medium transition-colors",
                    item.active ? "text-primary" : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {item.label}
                </Link>
              ))}
            </nav>
          </div>
        )}
      </header>
      <MobileDrawer model={model} />
      <main className="mx-auto w-full max-w-7xl flex-1">{children}</main>
      <ShellFooter branding={model.branding} repositoryUrl={model.repositoryUrl} icpBeian={model.icpBeian} />
    </div>
  );
}

/** Frameless museum-style gallery card slot override for the Editorial theme. */
export const editorialTheme: ThemePackage = {
  manifest: {
    id: "editorial",
    nameKey: "theme.packages.editorial.name",
    descriptionKey: "theme.packages.editorial.description",
    version: "1.0.0",
    apiVersion: THEME_API_VERSION,
    previewGradient: "linear-gradient(135deg, #f8fafc 0%, #cbd5e1 48%, #1e293b 100%)",
    author: "NyaGallery",
  },
  tokens: {
    "--radius": "0.35rem",
  },
  Shell: EditorialShell,
  slots: {
    "gallery.card": ({ asset, href, groupCount, groupLabel }) => {
      const targetHref = href ?? `/asset/${encodeURIComponent(asset.asset_key)}`;
      const isVideo = isVideoMedia(asset.mime_type);
      const isGif = isAnimatedGifMedia(asset.source_type);
      const ratio = asset.width && asset.height ? asset.height / asset.width : 1.35;
      return (
        <article className="group space-y-1.5">
          <Link
            href={targetHref}
            className="focus-ring relative block overflow-hidden rounded-[var(--radius)] border border-border/50 bg-muted/40 transition-all duration-300 hover:border-foreground/30"
          >
            <div style={{ paddingTop: `${(ratio * 100).toFixed(2)}%` }} className="relative w-full">
              {asset.thumb_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={fileUrl.thumb(asset.asset_key)}
                  alt={asset.title || asset.asset_key}
                  loading="lazy"
                  className="absolute inset-0 h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.03]"
                />
              ) : (
                <div className="absolute inset-0 grid place-items-center text-muted-foreground">
                  <ImageOff className="h-5 w-5" />
                </div>
              )}
              {(isVideo || isGif) && (
                <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white">
                  <Play className="h-2.5 w-2.5 fill-current" />
                  {isVideo ? "VIDEO" : "GIF"}
                </span>
              )}
              {groupCount && groupCount > 1 && (
                <span className="absolute left-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white">
                  {groupLabel ?? `${groupCount}P`}
                </span>
              )}
            </div>
          </Link>
          <div className="flex items-baseline justify-between gap-2 px-0.5">
            <Link
              href={targetHref}
              className="truncate text-xs font-medium text-foreground/90 transition-colors hover:text-primary"
            >
              {truncate(asset.title || asset.asset_key, 38)}
            </Link>
            {asset.artist && (
              <span className="shrink-0 truncate text-[11px] text-muted-foreground">
                {truncate(asset.artist, 18)}
              </span>
            )}
          </div>
        </article>
      );
    },
  },
};
