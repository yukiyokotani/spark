import fs from "node:fs";
import path from "node:path";
import MagicString from "magic-string";
import type { Plugin } from "vite";
import { defineConfig } from "vite";
import dts from "vite-plugin-dts";
import glsl from "vite-plugin-glsl";

/**
 * Configuration for a single WASM asset to externalize.
 */
type WasmEntry = {
  /** Absolute path to the source .wasm file (in the pkg/ directory). */
  srcPath: string;
  /** Regex matching `new URL('original_name.wasm', import.meta.url)` in the wrapper JS. */
  srcPattern: RegExp;
  /** Output filename in dist/ (e.g. "spark-worker-rs.wasm"). */
  outputName: string;
};

/**
 * Vite plugin to externalize WASM binaries as separate dist files.
 *
 * Vite's library mode always inlines assets referenced via
 * new URL(file, import.meta.url), even when assetsInlineLimit is 0.
 *
 * This plugin works around that by:
 *   1. Using Rollup's emitFile() API to write each .wasm to the output dir
 *      (bypasses Vite's asset inlining pipeline entirely).
 *   2. Rewriting the wasm-pack URL pattern in each wrapper JS from
 *        new URL('original_bg.wasm', import.meta.url)
 *      to the stable output name, e.g.:
 *        new URL('./spark-worker-rs.wasm', import.meta.url)
 *      Since the output name has no corresponding source file, Vite's
 *      renderChunk URL scanner leaves the expression for runtime resolution.
 */
function externalizeWasm(entries: WasmEntry[]): Plugin {
  return {
    name: "externalize-wasm",
    apply: "build",
    buildStart() {
      for (const entry of entries) {
        const wasmBuffer = fs.readFileSync(entry.srcPath);
        this.emitFile({
          type: "asset",
          fileName: entry.outputName,
          source: new Uint8Array(wasmBuffer),
        });
      }
    },
    transform(code, _id) {
      let modified = false;
      const ms = new MagicString(code);
      for (const entry of entries) {
        // Reset lastIndex before test() + matchAll()
        entry.srcPattern.lastIndex = 0;
        if (!entry.srcPattern.test(code)) continue;
        entry.srcPattern.lastIndex = 0;
        const replacement = `/* @vite-ignore */ new URL('./${entry.outputName}', import.meta.url)`;
        for (const match of code.matchAll(entry.srcPattern)) {
          if (match.index === undefined) continue;
          ms.overwrite(match.index, match.index + match[0].length, replacement);
          modified = true;
        }
      }
      return modified
        ? { code: ms.toString(), map: ms.generateMap({ hires: true }) }
        : null;
    },
  };
}

// WASM entry used by src/worker.ts (sorting, decoding, LoD)
const workerWasmEntry: WasmEntry = {
  srcPath: path.resolve(
    __dirname,
    "rust/spark-worker-rs/pkg/spark_worker_rs_bg.wasm",
  ),
  srcPattern:
    /new URL\(\s*['"]spark_worker_rs_bg\.wasm['"]\s*,\s*import\.meta\.url\s*\)/g,
  outputName: "spark-worker-rs.wasm",
};

// WASM entry used by src/SplatMesh.ts and src/SplatPager.ts (raycasting)
const mainWasmEntry: WasmEntry = {
  srcPath: path.resolve(__dirname, "rust/spark-rs/pkg/spark_rs_bg.wasm"),
  srcPattern:
    /new URL\(\s*['"]spark_rs_bg\.wasm['"]\s*,\s*import\.meta\.url\s*\)/g,
  outputName: "spark-rs.wasm",
};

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
  // Standalone worker build: emits dist/spark.worker.js + dist/spark.legacy-worker.js + dist/spark-worker-rs.wasm
  if (mode === "worker") {
    return {
      plugins: [
        glsl({ include: ["**/*.glsl"] }),
        externalizeWasm([workerWasmEntry, mainWasmEntry]),
      ],
      build: {
        lib: {
          entry: {
            "spark.worker": path.resolve(__dirname, "src/worker.ts"),
            "spark.legacy-worker": path.resolve(__dirname, "src/oldWorker.ts"),
          },
          formats: ["es"],
          fileName: (_format, entryName) => `${entryName}.js`,
        },
        minify: false,
        outDir: "dist",
        emptyOutDir: false,
        sourcemap: true,
      },
      // splatWorker.ts / OldSplatWorker.ts are pulled in transitively but never
      // executed inside the worker; define the constants so dead-code refs are valid JS.
      define: {
        __SPARK_WORKER_JS__: JSON.stringify("./spark.worker.js"),
        __SPARK_OLD_WORKER_JS__: JSON.stringify("./spark.legacy-worker.js"),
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

      externalizeWasm([mainWasmEntry]),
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
      __SPARK_OLD_WORKER_JS__: JSON.stringify("./spark.legacy-worker.js"),
    },
  };
});
