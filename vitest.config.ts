import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [solid()],
  test: {
    environment: "jsdom",
    include: ["ui/src/**/*.vitest.{ts,tsx}"],
    setupFiles: ["ui/src/__tests__/setup.ts"],
    clearMocks: true,
    restoreMocks: true,
    coverage: {
      provider: "v8",
      include: ["ui/src/**/*.{ts,tsx}"],
      exclude: [
        "ui/src/__tests__/**",
        "ui/src/**/*.test.ts",
        "ui/src/**/*.vitest.{ts,tsx}",
        "ui/src/sylva.ts",
        "ui/src/sylva-scene.ts",
        "ui/src/main.tsx",
        "ui/src/types.ts",
        "ui/src/assets.d.ts",
      ],
    },
  },
});
