import { builtinModules } from 'node:module';
import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import { build as viteBuild } from 'vite';

const NODE_BUILTINS = new Set([...builtinModules, ...builtinModules.map((mod) => `node:${mod}`)]);

async function buildStandaloneNodeScript({ inputPath, outDir, entryFileName }) {
  await viteBuild({
    configFile: false,
    logLevel: 'info',
    build: {
      outDir: resolve(outDir),
      emptyOutDir: true,
      ssr: true,
      target: 'node22',
      minify: false,
      rollupOptions: {
        input: resolve(inputPath),
        external: (id) => id.startsWith('node:') || NODE_BUILTINS.has(id),
        output: {
          format: 'es',
          entryFileNames: entryFileName,
        },
      },
    },
  });
}

function bundleStandaloneScriptsPlugin() {
  return {
    name: 'bundle-standalone-scripts',
    apply: 'build',
    async closeBundle() {
      await buildStandaloneNodeScript({
        inputPath: 'src/scanner/scanner.ts',
        outDir: 'out/scanner',
        entryFileName: 'scanner.mjs',
      });
      await buildStandaloneNodeScript({
        inputPath: 'src/main/elevated-worker.ts',
        outDir: 'out/worker',
        entryFileName: 'elevated-worker.mjs',
      });
    },
  };
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), bundleStandaloneScriptsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/preload/index.ts'),
        },
        output: {
          // Zwingend CommonJS, weil BrowserWindow mit sandbox: true läuft
          format: 'cjs',
        },
      },
    },
  },
  renderer: {
    root: resolve('src/renderer'),
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/renderer/index.html'),
        },
      },
    },
  },
});
