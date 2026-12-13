/**
 * 将 workers/cat-stats 打包为 Cloudflare Build Output Specification v1，
 * 供 `cf deploy --prebuilt` 零额外依赖直接部署。
 */

import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import config from "./cloudflare.config.mjs";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const outRoot = path.join(rootDir, ".cloudflare", "output", "v1");
const workerDir = path.join(outRoot, "workers", "default");
const bundleDir = path.join(workerDir, "bundle");

await rm(outRoot, { recursive: true, force: true });
await mkdir(bundleDir, { recursive: true });

await copyFile(path.join(rootDir, "src", "index.mjs"), path.join(bundleDir, "index.mjs"));

const rootConfig = {
  settings: {
    accountId: config.accountId,
  },
  buildContext: {
    isPreview: false,
  },
};

const { entrypoint: _unusedEntrypoint, ...workerFields } = config.worker;
void _unusedEntrypoint;

const workerConfig = {
  ...workerFields,
  manifest: {
    type: "complete",
    mainModule: "index.mjs",
    modules: {
      "index.mjs": { type: "esm" },
    },
  },
};

await writeFile(
  path.join(outRoot, "config.json"),
  JSON.stringify(rootConfig, null, 2) + "\n",
  "utf8"
);
await writeFile(
  path.join(workerDir, "worker.config.json"),
  JSON.stringify(workerConfig, null, 2) + "\n",
  "utf8"
);

console.log("Built Cloudflare Build Output v1 at", outRoot);
