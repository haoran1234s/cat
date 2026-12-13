/** Cloudflare Workers 配置文件：猫抚摸模拟器 UV/PV 统计与私密访客看板。 */
const config = {
  accountId: "ca583302f5c18b2b228781a9f720bb1f",
  worker: {
    name: "pet-the-cat-stats",
    entrypoint: "./src/index.mjs",
    compatibilityDate: "2026-12-12",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: false,
    domains: ["cat-stats.horizondream.me"],
    observability: {
      enabled: true,
      logs: { enabled: true, headSamplingRate: 1 },
      traces: { enabled: true, headSamplingRate: 0.05 },
    },
    env: {
      STATS_KV: {
        type: "kv",
        id: "0113ddb03726463c90662bac3c105af8",
      },
      ADMIN_TOKEN: {
        type: "secret",
      },
    },
  },
};

export default config;
