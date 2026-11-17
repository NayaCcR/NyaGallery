import { defaultTheme } from "@/themes/default";
import { editorialTheme } from "@/themes/editorial";
import type { ThemePackage } from "@/themes/types";

export const DEFAULT_THEME_PACKAGE_ID = "default";
export const THEME_PACKAGE_STORAGE_KEY = "nya.themePackage";

/**
 * Optional build-time theme override (`NEXT_PUBLIC_NYA_THEME=editorial`).
 * When set, the app locks to that theme package at build time; when unset,
 * users can preview and switch installed theme packages at runtime.
 */
const envTheme = (process.env.NEXT_PUBLIC_NYA_THEME || "").trim().toLowerCase();

export const THEME_PACKAGES: readonly ThemePackage[] = [defaultTheme, editorialTheme];

export const BUILD_LOCKED_THEME_ID: string | null =
  envTheme && THEME_PACKAGES.some((item) => item.manifest.id === envTheme) ? envTheme : null;

export function resolveThemePackage(id?: string | null): ThemePackage {
  const normalized = (id || "").trim().toLowerCase();
  return THEME_PACKAGES.find((item) => item.manifest.id === normalized) ?? defaultTheme;
}
