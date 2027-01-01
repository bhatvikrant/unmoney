import path from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import { defineConfig } from "vite";
import { cspCheck } from "./scripts/vite-csp.ts";
import { OCR_PATH, ocrFiles } from "./scripts/vite-ocr.ts";

/**
 * What the More page shows as the version: when this build was made, in Indian time, as
 * YYYY.MM.DD-HH:MM. Each deploy builds once, so it is when that deploy went out.
 */
function appVersion(at = new Date()): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.year}.${p.month}.${p.day}-${p.hour}:${p.minute}`;
}

const builtAt = new Date();
const version = appVersion(builtAt);

export default defineConfig({
  define: {
    "import.meta.env.VITE_APP_VERSION": JSON.stringify(version),
    "import.meta.env.VITE_APP_BUILT_AT": JSON.stringify(builtAt.getTime()),
    "import.meta.env.VITE_OCR_PATH": JSON.stringify(OCR_PATH),
  },
  plugins: [
    react(),
    cspCheck(),
    ocrFiles(),
    // /version.json: what the newest deploy is. Never precached (not in globPatterns), so src/lib/pwa.ts always
    // reads it from the server and can tell an app running an old copy from its service worker that it is behind.
    {
      name: "unmoney-version",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ version, builtAt: builtAt.getTime() }) });
      },
    },
    // The text font, asked for alongside the scripts. Without this the browser only requests it once the first text is
    // laid out, so a first visit paints in the system font and then reflows. Latin only: the file with ₹ (latin-ext)
    // still loads on first use, since the public pages never need it.
    {
      name: "unmoney-font-preload",
      transformIndexHtml: {
        order: "post",
        handler(_html, ctx) {
          const font = Object.keys(ctx.bundle ?? {}).find((f) => /geist-latin-wght-normal-[\w-]+\.woff2$/.test(f));
          return font ? [{ tag: "link", attrs: { rel: "preload", as: "font", type: "font/woff2", href: "/" + font, crossorigin: true }, injectTo: "head" }] : [];
        },
      },
    },
    tailwindcss(),
    VitePWA({
      // src/lib/pwa.ts registers the worker and asks before reloading into a new version
      registerType: "prompt",
      injectRegister: false,
      // our own worker (src/sw.ts), so it can receive files shared from other apps
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      // The receipt reader (src/lib/ocr.ts) and its engine (ocr/, scripts/vite-ocr.ts) are fetched the first
      // time a photo is attached: precaching them would only cost every device a download it may never use.
      // The superadmin dashboard (src/pages/admin, lazy in App.tsx) is fetched when it is opened, never precached onto
      // everyone's device. What only it uses lands in its own chunk, named after the page.
      // Bank logos (public/banks) are fetched when a method names that bank, and kept by src/sw.ts from then on.
      injectManifest: { globPatterns: ["**/*.{js,css,html,svg,png,ico,woff2,mp3}"], globIgnores: ["**/AdminPage-*.js", "**/ocr-*.js", "ocr/**", "og.png", "banks/**"] },
      includeAssets: ["icon.svg", "favicon.ico", "apple-touch-icon-180x180.png"],
      manifest: {
        id: "/",
        name: "UnMoney",
        short_name: "UnMoney",
        description: "Track income, expenses and transfers across every account.",
        theme_color: "#ffffff",
        background_color: "#ffffff",
        display: "standalone",
        start_url: "/",
        scope: "/",
        // Coming back from UnSplit (/unsplit/return) lands in the UnMoney window that is already
        // open, not a second one, where the browser captures links into installed apps
        // (desktop Chrome 139+; iOS always uses its in-app browser for links that leave an app).
        launch_handler: { client_mode: "navigate-existing" },
        categories: ["finance", "productivity"],
        // icons in public/ come from `npm run icons` (pwa-assets.config.ts)
        icons: [
          { src: "pwa-64x64.png", sizes: "64x64", type: "image/png" },
          { src: "pwa-192x192.png", sizes: "192x192", type: "image/png" },
          { src: "pwa-512x512.png", sizes: "512x512", type: "image/png" },
          { src: "maskable-icon-512x512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
        // Android: UnMoney shows up in the share menu for spreadsheets, so Money Manager's
        // "Export to Excel" can hand its file straight over. src/sw.ts receives the POST.
        share_target: {
          action: "/import/share",
          method: "POST",
          enctype: "multipart/form-data",
          params: {
            title: "title",
            text: "text",
            files: [{
              name: "file",
              accept: [
                ".xlsx", ".xls", ".csv", ".tsv",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "application/vnd.ms-excel",
                "text/csv",
                "text/tab-separated-values",
                "application/octet-stream",
              ],
            }],
          },
        },
        shortcuts: [
          { name: "Add transaction", short_name: "Add", url: "/t/new", icons: [{ src: "pwa-192x192.png", sizes: "192x192", type: "image/png" }] },
          { name: "Stats", url: "/stats", icons: [{ src: "pwa-192x192.png", sizes: "192x192", type: "image/png" }] },
        ],
      },
    }),
  ],
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  // PostHog (src/lib/analytics.ts) sends to /ingest; vercel.json passes it on in production, this does in dev
  server: {
    proxy: {
      "/ingest/static": { target: "https://us-assets.i.posthog.com", changeOrigin: true, rewrite: (p) => p.replace(/^\/ingest/, "") },
      "/ingest": { target: "https://us.i.posthog.com", changeOrigin: true, rewrite: (p) => p.replace(/^\/ingest/, "") },
    },
  },
  build: {
    rollupOptions: {
      output: {
        // React and Convex only change when they are upgraded: in chunks of their own they stay in the
        // service worker's cache across deploys, so an update downloads the app's code and little else.
        manualChunks(id) {
          if (/[\\/]src[\\/]lib[\\/](ocr|receiptAmount|receiptImage)\.ts$/.test(id) || /[\\/]node_modules[\\/](tesseract\.js|idb-keyval|wasm-feature-detect|is-url|regenerator-runtime|bmp-js|zlibjs)[\\/]/.test(id)) return "ocr";
          if (!id.includes("node_modules")) return;
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler|react-router)[\\/]/.test(id)) return "react";
          if (/[\\/]node_modules[\\/](convex|@convex-dev|@auth)[\\/]/.test(id)) return "convex";
          // fetched after the first paint (src/lib/analytics.ts), and only when a PostHog key is set
          if (/[\\/]node_modules[\\/](posthog-js|@posthog)[\\/]/.test(id)) return "posthog";
        },
      },
    },
  },
});
