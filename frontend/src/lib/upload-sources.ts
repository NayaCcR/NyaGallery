import type { LucideIcon } from "lucide-react";

export type BuiltinUploadSourceId = "local" | "remote" | "platforms" | "migration";
export type UploadSourceId = BuiltinUploadSourceId | (string & {});

export type UnifiedTaskStatus = "queued" | "running" | "success" | "error";

export interface UnifiedUploadTask {
  id: string;
  sourceId: UploadSourceId;
  sourceLabel: string;
  label: string;
  subtitle?: string;
  thumbnail?: string | null;
  status: UnifiedTaskStatus;
  message?: string;
  assetKey?: string;
  run: () => Promise<{ message: string; assetKey?: string }>;
}

export interface UploadSourceProvider {
  id: UploadSourceId;
  labelKey: string;
  icon: LucideIcon;
  order?: number;
  isAvailable: (ctx: { isAdmin: boolean; enabledPlatforms: Record<string, boolean>; migrationEnabled: boolean }) => boolean;
}

const customProviders: UploadSourceProvider[] = [];

/** Register a third-party upload source provider into `/upload`. */
export function registerUploadSourceProvider(provider: UploadSourceProvider): () => void {
  const existing = customProviders.findIndex((item) => item.id === provider.id);
  if (existing >= 0) customProviders[existing] = provider;
  else customProviders.push(provider);
  return () => {
    const idx = customProviders.findIndex((item) => item.id === provider.id);
    if (idx >= 0) customProviders.splice(idx, 1);
  };
}

export function getCustomUploadSourceProviders(): readonly UploadSourceProvider[] {
  return customProviders;
}
