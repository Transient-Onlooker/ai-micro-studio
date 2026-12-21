import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
  root: path("./"),
  publicDir: path("../public/"),
  cacheDir: path("../node_modules/.vite-design/"),
  plugins: [react()],
  // 仅浏览器原型入口替换桌面桥。普通 dev、build 和 Tauri 构建不加载此配置。
  resolve: { alias: {
    "@tauri-apps/api/core": path("simulator.ts"),
    "@tauri-apps/api/window": path("window.ts"),
  } },
  server: {
    host: "127.0.0.1", port: 14326, strictPort: true, cors: false,
    fs: { strict: true, allow: [path("./"), path("../src/"), path("../public/"), path("../node_modules/")] },
    headers: {
      "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws://127.0.0.1:14326; frame-ancestors 'self'; object-src 'none'; base-uri 'none'",
      "Permissions-Policy": "microphone=(), camera=(), usb=(), serial=(), hid=(), bluetooth=()",
    },
  },
});
