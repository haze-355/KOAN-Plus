import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  build: {
    target: ["chrome102", "firefox140"],
    outDir: "dist",
    emptyOutDir: true,
  },
  test: {
    exclude: [...configDefaults.exclude, "scratch/**"],
  },
});
