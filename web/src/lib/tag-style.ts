/**
 * Booru tag category palette. Hues mirror the server catalog colors so chips look the same
 * everywhere (gallery cards, filters, detail page, tag catalog).
 */
const TAG_TONES: Record<string, string> = {
  general: "215 16% 52%",
  artist: "32 95% 48%",
  uploader: "32 95% 48%",
  source: "173 80% 38%",
  character: "142 64% 40%",
  series: "217 91% 58%",
  type: "271 81% 60%",
  clothing: "330 81% 58%",
  rating: "0 78% 56%",
  date: "215 14% 48%",
  meta: "258 80% 62%",
};

export const TAG_CATEGORY_ORDER = [
  "artist",
  "character",
  "series",
  "clothing",
  "general",
  "type",
  "meta",
  "rating",
  "source",
  "uploader",
  "date",
];

export function tagTone(category: string): string {
  return TAG_TONES[category] ?? TAG_TONES.general;
}

export function tagToneStyle(category: string): React.CSSProperties {
  return { ["--tag" as string]: tagTone(category) } as React.CSSProperties;
}

export function ratingTone(rating?: string): string {
  switch ((rating || "").toLowerCase()) {
    case "r18":
      return "350 82% 56%";
    case "r18g":
      return "0 72% 42%";
    default:
      return "152 60% 40%";
  }
}

/** Stable pleasant hue derived from a string (used for avatar initials). */
export function hashHue(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i++) {
    h = (h * 31 + input.charCodeAt(i)) >>> 0;
  }
  return h % 360;
}
