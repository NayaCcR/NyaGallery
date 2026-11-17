import { THEME_API_VERSION, type ThemePackage } from "@/themes/types";

export const defaultTheme: ThemePackage = {
  manifest: {
    id: "default",
    nameKey: "theme.packages.default.name",
    descriptionKey: "theme.packages.default.description",
    version: "1.0.0",
    apiVersion: THEME_API_VERSION,
    previewGradient: "linear-gradient(135deg, #22d3ee 0%, #6366f1 55%, #0f172a 100%)",
    author: "NyaGallery",
  },
};
