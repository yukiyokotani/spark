import fs from "node:fs";
import path from "node:path";
import MagicString from "magic-string";
import type { Plugin } from "vite";
import { defineConfig } from "vite";
import dts from "vite-plugin-dts";
import glsl from "vite-plugin-glsl";

/**
 * Vite plugin to externalize the WASM binary as a separate file.
 *
 * Vite's library mode always inlines assets referenced via
 * new URL(file, import.meta.url), even when assetsInlineLimit is 0.
 *
 * This plugin works around that by:
 *   1. Using Rollup's emitFile() API to write spark.wasm to the output dir
 *      (bypasses Vite's asset inlining pipeline entirely).
 *   2. Rewriting the wasm-pack URL pattern in spark_internal_rs.js from
 *        new URL('spark_internal_rs_bg.wasm', import.meta.url)
 *      to the stable output name:
 *        new URL('./spark.wasm', import.meta.url)
 *      Since spark.wasm has no corresponding source file, Vite's renderChunk
 *      URL scanner leaves the expression untouched for runtime resolution.
 */
function externalizeWasm(): Plugin {
  const wasmSrcPath = path.resolve(
    __dirname,
    "rust/spark-internal-rs/pkg/spark_internal_rs_bg.wasm",
  );
  const wasmOutputName = "spark.wasm";

  return {
    name: "externalize-wasm",
    apply: "build",
    buildStart() {
      const wasmBuffer = fs.readFileSync(wasmSrcPath);
      this.emitFile({
        type: "asset",
        fileName: wasmOutputName,
        source: new Uint8Array(wasmBuffer),
      });
    },
    transform(code, id) {
      if (!id.includes("spark_internal_rs")) return null;
      const pattern =
        /new URL\(\s*['"]spark_internal_rs_bg\.wasm['"]\s*,\s*import\.meta\.url\s*\)/g;
      if (!pattern.test(code)) return null;
      // Reset lastIndex after test()
      pattern.lastIndex = 0;
      const replacement = `/* @vite-ignore */ new URL('./${wasmOutputName}', import.meta.url)`;
      const ms = new MagicString(code);
      for (const match of code.matchAll(pattern)) {
        if (match.index === undefined) continue;
        ms.overwrite(match.index, match.index + match[0].length, replacement);
      }
      return { code: ms.toString(), map: ms.generateMap({ hires: true }) };
    },
  };
}

/**
 * Vite plugin to fix WASM data URL compatibility with webpack/Next.js.
 *
 * wasm-pack generates code like: new URL("data:...", import.meta.url)
 * The import.meta.url argument is unnecessary for data: URLs and causes
 * webpack/Vite to incorrectly try to rewrite the URL as a file path.
 *
 * This plugin transforms:
 *   new URL("data:...", import.meta.url) → new URL("data:...")
 *
 * Uses magic-string to ensure proper source map generation.
 *
 * See: https://github.com/sparkjsdev/spark/issues/95
 */
function fixWasmDataUrl(): Plugin {
  return {
    name: "fix-wasm-data-url",
    renderChunk(code) {
      // Match: new URL("data:...", import.meta.url)
      // The data URL can contain any characters including quotes (escaped)
      const dataUrlPattern =
        /new\s+URL\(\s*("data:[^"]*")\s*,\s*import\.meta\.url\s*\)/g;

      const matches = [...code.matchAll(dataUrlPattern)];
      if (matches.length === 0) return null;

      const magicString = new MagicString(code);
      for (const match of matches) {
        if (match.index === undefined) continue;
        const start = match.index;
        const end = start + match[0].length;
        const replacement = `new URL(${match[1]})`;
        magicString.overwrite(start, end, replacement);
      }

      return {
        code: magicString.toString(),
        map: magicString.generateMap({ hires: true }),
      };
    },
  };
}

const assetsDirectory = "examples/assets";
const localAssetsDirectoryExist = fs.existsSync(assetsDirectory);
if (!localAssetsDirectoryExist) {
  console.log(
    "************************************************************************",
  );
  console.log(" Examples assets will be fetched from an external server.");
  console.log(
    " To work offline you can download them: npm run assets:download",
  );
  console.log(
    "************************************************************************",
  );
}

export default defineConfig(({ mode }) => {
  // Standalone worker build: emits dist/spark.worker.js + dist/spark.wasm
  if (mode === "worker") {
    return {
      plugins: [glsl({ include: ["**/*.glsl"] }), externalizeWasm()],
      build: {
        lib: {
          entry: path.resolve(__dirname, "src/worker.ts"),
          formats: ["es"],
          fileName: () => "spark.worker.js",
        },
        minify: false,
        outDir: "dist",
        emptyOutDir: false,
        sourcemap: true,
      },
      // splatWorker.ts is pulled in transitively but never executed inside the
      // worker; define the constant so the dead-code reference is valid JS.
      define: {
        __SPARK_WORKER_JS__: JSON.stringify("./spark.worker.js"),
      },
    };
  }

  const isMinify = mode === "production";
  const isFirstPass = mode === "production";

  return {
    appType: "mpa",

    plugins: [
      glsl({
        include: ["**/*.glsl"],
      }),

      dts({ outDir: "dist/types" }),

      externalizeWasm(),

      // Fallback: strip import.meta.url from any remaining WASM data URLs
      // (no-op when externalizeWasm succeeds, kept for safety)
      fixWasmDataUrl(),
      {
        name: "serve-node-modules-alias",
        configureServer(server) {
          const baseUrlPath = "/examples/js/vendor/";

          server.middlewares.use((req, res, next) => {
            if (!req.url.startsWith(baseUrlPath)) return next();

            const relModulePath = req.url.slice(baseUrlPath.length); // safe substring
            const absPath = path.resolve("node_modules", relModulePath);

            if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
              const ext = path.extname(absPath);
              const contentType =
                {
                  ".js": "application/javascript",
                  ".mjs": "application/javascript",
                  ".css": "text/css",
                  ".json": "application/json",
                }[ext] || "application/octet-stream";

              res.setHeader("Content-Type", contentType);
              fs.createReadStream(absPath).pipe(res);
            } else {
              res.statusCode = 404;
              res.end(`Not found: ${relModulePath}`);
            }
          });

          console.log(`📦 Dev alias active: ${baseUrlPath} → node_modules/*`);
        },
      },
    ],

    build: {
      minify: isMinify,
      lib: {
        entry: path.resolve(__dirname, "src/index.ts"),
        name: "spark",
        formats: ["es", "cjs"],
        fileName: (format) => {
          const base = format === "es" ? "spark.module" : `spark.${format}`;
          return isMinify ? `${base}.min.js` : `${base}.js`;
        },
      },
      sourcemap: true,
      rollupOptions: {
        external: ["three"],
        output: {
          globals: {
            three: "THREE",
          },
        },
      },
      emptyOutDir: isFirstPass,
    },

    worker: {
      rollupOptions: {
        treeshake: "smallest",
      },
      plugins: () => [
        glsl({
          include: ["**/*.glsl"],
        }),
      ],
    },

    server: {
      watch: {
        usePolling: true,
      },
      port: 8080,
    },

    optimizeDeps: {
      force: true,
      exclude: ["three"], // prevent Vite pre-bundling
    },

    define: {
      sparkLocalAssets: localAssetsDirectoryExist,
      __SPARK_WORKER_JS__: JSON.stringify("./spark.worker.js"),
    },
  };
});
