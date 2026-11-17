import type { ComponentType, ReactNode } from "react";
import type { ShellModel } from "@/components/layout/shell-model";
import type { Asset } from "@/lib/types";

export const THEME_API_VERSION = "1.0";

export interface ThemeSlotPropsMap {
  "header.actions": {
    layout: "sidebar" | "topbar";
  };
  "sidebar.footer": {
    collapsed: boolean;
  };
  "gallery.card": {
    asset: Asset;
    activeTags: string[];
    onTagClick?: (tag: string) => void;
    href?: string;
    groupCount?: number;
    groupLabel?: string;
    staggerIndex?: number;
    fallback: ReactNode;
  };
  "asset.detail.sidebar": {
    asset: Asset;
  };
  "upload.sources": {
    activeSourceId: string;
    onSelectSource: (id: string) => void;
  };
  "shell.layout": {
    model: ShellModel;
    children: ReactNode;
    fallback: ReactNode;
  };
}

export type ThemeSlotName = keyof ThemeSlotPropsMap;

export type ThemeSlotRenderer<K extends ThemeSlotName> = (props: ThemeSlotPropsMap[K]) => ReactNode;

export type ThemeSlotRenderers = {
  [K in ThemeSlotName]?: ThemeSlotRenderer<K>;
};

export interface ThemeManifest {
  id: string;
  nameKey: string;
  descriptionKey: string;
  version: string;
  apiVersion: string;
  previewGradient: string;
  author?: string;
}

export interface ThemePackage {
  manifest: ThemeManifest;
  /** Optional CSS custom properties applied to :root while this theme package is active. */
  tokens?: Record<string, string>;
  /** Optional runtime component slot overrides/extensions. */
  slots?: ThemeSlotRenderers;
  /** Optional full build-time / runtime Shell replacement. */
  Shell?: ComponentType<{ model: ShellModel; children: ReactNode }>;
}
