import type { Config } from "tailwindcss";

// Color tokens mirror the Android DarkColorScheme in
// apps/android/app/src/main/kotlin/io/nomoxcel/utxo/ui/theme/Theme.kt
// so the web build feels like the same product as the phone app.
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        bg: "#0D0D0D",
        surface: "#141414",
        surfaceVariant: "#1E1E1E",
        primary: "#F7931A",
        onPrimary: "#1A1A1A",
        primaryContainer: "#3D2400",
        onPrimaryContainer: "#FFDBC8",
        secondary: "#FFD54F",
        onSecondary: "#2B1700",
        onSurface: "#E8E0D8",
        onSurfaceVariant: "#9E9689",
        outline: "#3A3530",
        error: "#CF6679",
        successDot: "#4CAF50",
        warnDot: "#FBC02D",
        errorDot: "#F44336",
      },
      fontFamily: {
        mono: [
          "JetBrains Mono",
          "ui-monospace",
          "SFMono-Regular",
          "Menlo",
          "monospace",
        ],
      },
      borderRadius: {
        card: "12px",
        pill: "9999px",
      },
      boxShadow: {
        card: "0 1px 3px rgba(0,0,0,0.4), 0 8px 24px rgba(0,0,0,0.25)",
      },
    },
  },
  plugins: [],
} satisfies Config;
