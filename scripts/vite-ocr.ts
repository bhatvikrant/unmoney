import { createReadStream, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Plugin } from "vite";

const require = createRequire(import.meta.url);
/** Where a package is installed, looked up from another package when it is that one's dependency. */
const root = (name: string, from = require) => path.dirname(from.resolve(`${name}/package.json`));
const versionOf = (dir: string) => (JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { version: string }).version;

const engine = root("tesseract.js");
const core = root("tesseract.js-core", createRequire(path.join(engine, "package.json")));
const english = root("@tesseract.js-data/eng");

/** The versions are in the address, so vercel.json can let browsers keep these files for good. */
export const OCR_PATH = `/ocr/${[engine, core, english].map(versionOf).join("-")}`;

/** What src/lib/ocr.ts fetches: the worker, one engine (by what the device's WebAssembly can do) and the English model. */
const FILES: Record<string, string> = {
  "worker.min.js": path.join(engine, "dist/worker.min.js"),
  ...Object.fromEntries(["tesseract-core-relaxedsimd-lstm", "tesseract-core-simd-lstm", "tesseract-core-lstm"].map((f) => [`${f}.wasm.js`, path.join(core, `${f}.wasm.js`)])),
  "eng.traineddata.gz": path.join(english, "4.0.0_best_int/eng.traineddata.gz"),
};

/** Serves the receipt reader's files from the app's own address. By default Tesseract.js loads them, code included, from a CDN. */
export function ocrFiles(): Plugin {
  return {
    name: "unmoney-ocr-files",
    generateBundle() {
      for (const [name, file] of Object.entries(FILES)) this.emitFile({ type: "asset", fileName: `${OCR_PATH.slice(1)}/${name}`, source: readFileSync(file) });
    },
    configureServer(server) {
      server.middlewares.use(OCR_PATH, (req, res, next) => {
        const file = FILES[(req.url ?? "").split("?")[0].slice(1)];
        if (!file) return next();
        res.setHeader("Content-Type", file.endsWith(".js") ? "text/javascript" : "application/gzip");
        createReadStream(file).pipe(res);
      });
    },
  };
}
