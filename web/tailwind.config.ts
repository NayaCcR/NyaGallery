import type { Config } from "tailwindcss";
import tailwindPreset from "@nayaccr/theme/tailwind";

const config: Config = {
  presets: [tailwindPreset],
  content: [
    "./index.html",
    "./src/**/*.{ts,tsx}",
    "./node_modules/@nayaccr/ui/dist/**/*.{js,mjs}",
  ],
  theme: {
    container: {
      center: true,
      padding: "1rem",
      screens: {
        "2xl": "1536px",
      },
    },
  },
  plugins: [],
};

export default config;
