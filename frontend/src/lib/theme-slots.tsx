"use client";

import {
  Component,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { runThemeTransition, type ThemeTransitionOrigin } from "@/lib/theme-transitions";
import {
  BUILD_LOCKED_THEME_ID,
  DEFAULT_THEME_PACKAGE_ID,
  THEME_PACKAGE_STORAGE_KEY,
  THEME_PACKAGES,
  resolveThemePackage,
} from "@/themes/registry";
import type { ThemePackage, ThemeSlotName, ThemeSlotPropsMap, ThemeSlotRenderer } from "@/themes/types";

type RuntimeSlotEntry<K extends ThemeSlotName = ThemeSlotName> = {
  id: string;
  slot: K;
  render: ThemeSlotRenderer<K>;
};

const runtimeListeners = new Set<() => void>();
const runtimeSlots: RuntimeSlotEntry[] = [];

/** Register a runtime slot component (callable by runtime plugins or extensions). Returns an unregister callback. */
export function registerRuntimeSlot<K extends ThemeSlotName>(
  id: string,
  slot: K,
  render: ThemeSlotRenderer<K>
): () => void {
  const existingIdx = runtimeSlots.findIndex((item) => item.id === id && item.slot === slot);
  const entry: RuntimeSlotEntry<K> = { id, slot, render };
  if (existingIdx >= 0) runtimeSlots[existingIdx] = entry as unknown as RuntimeSlotEntry;
  else runtimeSlots.push(entry as unknown as RuntimeSlotEntry);
  runtimeListeners.forEach((listener) => listener());
  return () => {
    const idx = runtimeSlots.findIndex((item) => item.id === id && item.slot === slot);
    if (idx >= 0) {
      runtimeSlots.splice(idx, 1);
      runtimeListeners.forEach((listener) => listener());
    }
  };
}

interface ThemePackageContextValue {
  activeTheme: ThemePackage;
  themes: readonly ThemePackage[];
  lockedByBuild: boolean;
  setThemePackage: (themeId: string, origin?: ThemeTransitionOrigin) => void;
  getSlotRenderer: <K extends ThemeSlotName>(slot: K) => ThemeSlotRenderer<K> | null;
  getRuntimeExtensions: <K extends ThemeSlotName>(slot: K) => Array<RuntimeSlotEntry<K>>;
}

const ThemePackageContext = createContext<ThemePackageContextValue | null>(null);

function applyThemePackageTokens(pkg: ThemePackage, previousKeys: string[]): string[] {
  if (typeof document === "undefined") return [];
  const root = document.documentElement;
  for (const key of previousKeys) {
    root.style.removeProperty(key);
  }
  if (pkg.manifest.id === DEFAULT_THEME_PACKAGE_ID) {
    delete root.dataset.themePackage;
  } else {
    root.dataset.themePackage = pkg.manifest.id;
  }
  const appliedKeys: string[] = [];
  if (pkg.tokens) {
    for (const [key, value] of Object.entries(pkg.tokens)) {
      root.style.setProperty(key, value);
      appliedKeys.push(key);
    }
  }
  return appliedKeys;
}

export function ThemeSlotProvider({ children }: { children: ReactNode }) {
  const [themeId, setThemeId] = useState<string>(BUILD_LOCKED_THEME_ID ?? DEFAULT_THEME_PACKAGE_ID);
  const [runtimeVersion, setRuntimeVersion] = useState(0);

  useEffect(() => {
    const onRuntimeUpdate = () => setRuntimeVersion((v) => v + 1);
    runtimeListeners.add(onRuntimeUpdate);
    return () => {
      runtimeListeners.delete(onRuntimeUpdate);
    };
  }, []);

  useEffect(() => {
    if (BUILD_LOCKED_THEME_ID) return;
    try {
      const stored = window.localStorage.getItem(THEME_PACKAGE_STORAGE_KEY);
      if (stored) setThemeId(resolveThemePackage(stored).manifest.id);
    } catch {
      /* ignore */
    }
  }, []);

  const activeTheme = useMemo(() => resolveThemePackage(themeId), [themeId]);

  useEffect(() => {
    const applied = applyThemePackageTokens(activeTheme, []);
    return () => {
      if (typeof document === "undefined") return;
      for (const key of applied) {
        document.documentElement.style.removeProperty(key);
      }
    };
  }, [activeTheme]);

  const setThemePackage = useCallback((nextId: string, origin?: ThemeTransitionOrigin) => {
    if (BUILD_LOCKED_THEME_ID) return;
    const resolved = resolveThemePackage(nextId);
    runThemeTransition(() => {
      setThemeId(resolved.manifest.id);
    }, origin);
    try {
      window.localStorage.setItem(THEME_PACKAGE_STORAGE_KEY, resolved.manifest.id);
    } catch {
      /* ignore */
    }
  }, []);

  const getSlotRenderer = useCallback(
    <K extends ThemeSlotName>(slot: K): ThemeSlotRenderer<K> | null => {
      void runtimeVersion;
      const runtimeMatch = runtimeSlots.find((item) => item.slot === slot);
      if (runtimeMatch) return runtimeMatch.render as unknown as ThemeSlotRenderer<K>;
      const themeRenderer = activeTheme.slots?.[slot];
      return (themeRenderer ?? null) as ThemeSlotRenderer<K> | null;
    },
    [activeTheme, runtimeVersion]
  );

  const getRuntimeExtensions = useCallback(
    <K extends ThemeSlotName>(slot: K): Array<RuntimeSlotEntry<K>> => {
      void runtimeVersion;
      return runtimeSlots.filter((item) => item.slot === slot) as unknown as Array<RuntimeSlotEntry<K>>;
    },
    [runtimeVersion]
  );

  const value = useMemo<ThemePackageContextValue>(
    () => ({
      activeTheme,
      themes: THEME_PACKAGES,
      lockedByBuild: Boolean(BUILD_LOCKED_THEME_ID),
      setThemePackage,
      getSlotRenderer,
      getRuntimeExtensions,
    }),
    [activeTheme, setThemePackage, getSlotRenderer, getRuntimeExtensions]
  );

  return <ThemePackageContext.Provider value={value}>{children}</ThemePackageContext.Provider>;
}

export function useThemePackage(): ThemePackageContextValue {
  const ctx = useContext(ThemePackageContext);
  if (!ctx) {
    throw new Error("useThemePackage must be used within ThemeSlotProvider");
  }
  return ctx;
}

export function useThemeSlot<K extends ThemeSlotName>(slot: K): ThemeSlotRenderer<K> | null {
  const ctx = useContext(ThemePackageContext);
  return ctx ? ctx.getSlotRenderer(slot) : null;
}

class SlotErrorBoundary extends Component<
  { fallback?: ReactNode; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    /* Isolate faulty theme slot renderers so core UI never crashes. */
  }

  render() {
    if (this.state.hasError) return this.props.fallback ?? null;
    return this.props.children;
  }
}

export function ThemeSlot<K extends ThemeSlotName>({
  name,
  props,
  fallback = null,
}: {
  name: K;
  props: ThemeSlotPropsMap[K];
  fallback?: ReactNode;
}) {
  const renderer = useThemeSlot(name);
  if (!renderer) return <>{fallback}</>;
  return <SlotErrorBoundary fallback={fallback}>{renderer(props)}</SlotErrorBoundary>;
}
