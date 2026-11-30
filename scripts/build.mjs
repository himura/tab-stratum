// Bundle the extension into dist/ (load dist/manifest.json in about:debugging).
import * as esbuild from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";

const watch = process.argv.includes("--watch");
await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
await cp("static", "dist", { recursive: true });
for (const page of ["popup", "options"]) await cp(`src/${page}/${page}.html`, `dist/${page}/${page}.html`);
await cp("src/shared/style.css", "dist/shared/style.css");

const options = {
  entryPoints: {
    background: "src/background/index.ts",
    "popup/popup": "src/popup/popup.ts",
    "options/options": "src/options/options.ts",
  },
  outdir: "dist",
  bundle: true,
  format: "iife",
  target: "firefox139",
  sourcemap: "linked",
  logLevel: "info",
};
if (watch) await (await esbuild.context(options)).watch();
else await esbuild.build(options);
