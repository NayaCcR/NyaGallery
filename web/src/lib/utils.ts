export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

export function tagCategory(tag: string): string {
  const idx = tag.indexOf(":");
  return idx >= 0 ? tag.slice(0, idx) : "general";
}

export function tagBody(tag: string): string {
  const idx = tag.indexOf(":");
  return (idx >= 0 ? tag.slice(idx + 1) : tag).replace(/_/g, " ");
}

const TECHNICAL_PREFIXES = ["date:", "meta:aspect_", "meta:landscape", "meta:portrait", "meta:square", "meta:unusual_aspect", "source:", "type:", "rating:", "uploader:"];

export function isTechnicalTag(tag: string): boolean {
  return TECHNICAL_PREFIXES.some((p) => tag.startsWith(p));
}

export function isHiddenTag(tag: string): boolean {
  return tag === "meta:hide" || tag.startsWith("meta:hide_") || tag.startsWith("meta:hide-");
}

export function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

const VIDEO_EXT_RE = /\.(mp4|m4v|webm|mov|mkv|ogv)$/i;
const TEXT_EXT_RE = /\.(txt|md|markdown|mdx|rst|org|log|prompt|lrc|srt|vtt|ini|conf|csv|tsv|json|yaml|yml|toml)$/i;

export function isVideoAsset(asset: { mime_type?: string; source_type?: string; original_path?: string }): boolean {
  if (asset.mime_type?.toLowerCase().startsWith("video/")) return true;
  if (asset.source_type?.toLowerCase() === "video") return true;
  if (asset.original_path && VIDEO_EXT_RE.test(asset.original_path)) return true;
  return false;
}

export function isTextAsset(asset: { mime_type?: string; source_type?: string; original_path?: string }): boolean {
  if (asset.source_type?.toLowerCase() === "text") return true;
  const mime = asset.mime_type?.toLowerCase().split(";")[0]?.trim() || "";
  if (mime.startsWith("text/") && mime !== "text/html") return true;
  if (mime === "application/json" || mime === "application/yaml" || mime === "application/x-yaml" || mime === "application/toml") {
    return true;
  }
  if (asset.original_path && TEXT_EXT_RE.test(asset.original_path)) return true;
  return false;
}

export function getTextFormat(asset: {
  extra?: Record<string, unknown>;
  original_path?: string;
  mime_type?: string;
}): "markdown" | "plain" | "json" | "yaml" | "toml" | "csv" {
  const fromExtra = typeof asset.extra?.text_format === "string" ? asset.extra.text_format.toLowerCase() : "";
  if (fromExtra === "markdown" || fromExtra === "plain" || fromExtra === "json" || fromExtra === "yaml" || fromExtra === "toml" || fromExtra === "csv") {
    return fromExtra;
  }
  const pathLower = (asset.original_path || "").toLowerCase();
  if (/\.(md|markdown|mdx)$/.test(pathLower)) return "markdown";
  if (pathLower.endsWith(".json")) return "json";
  if (/\.(yaml|yml)$/.test(pathLower)) return "yaml";
  if (pathLower.endsWith(".toml")) return "toml";
  if (/\.(csv|tsv)$/.test(pathLower)) return "csv";
  const mime = (asset.mime_type || "").toLowerCase();
  if (mime.includes("markdown")) return "markdown";
  if (mime.includes("json")) return "json";
  if (mime.includes("yaml")) return "yaml";
  if (mime.includes("toml")) return "toml";
  if (mime.includes("csv")) return "csv";
  return "plain";
}

export function getTextFormatBadge(asset: {
  extra?: Record<string, unknown>;
  original_path?: string;
  mime_type?: string;
}): string {
  const fmt = getTextFormat(asset);
  switch (fmt) {
    case "markdown":
      return "MD";
    case "json":
      return "JSON";
    case "yaml":
      return "YAML";
    case "toml":
      return "TOML";
    case "csv":
      return "CSV";
    default:
      return "TXT";
  }
}

export function formatBytes(bytes: number): string {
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

export function formatDate(raw?: string): string {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
