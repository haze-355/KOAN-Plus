import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    target: ["chrome102", "firefox140"],
    outDir: "dist",
    emptyOutDir: true,
  },
});
