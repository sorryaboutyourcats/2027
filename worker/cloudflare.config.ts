import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.js" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "wall-2027",
    entrypoint,
    compatibilityDate: "2026-12-23",
    compatibilityFlags: ["nodejs_compat"],
    observability: {
      enabled: true,
      logs: {
        enabled: true,
        headSamplingRate: 1,
        invocationLogs: true,
        persist: true,
      },
      traces: {
        enabled: true,
        headSamplingRate: 0.05,
        persist: true,
      },
      issues: {
        enabled: true,
      },
    },
    env: {
      DB: bindings.d1({
        id: "52d302c3-8e03-480c-85d3-813d833867c1",
        name: "wall-2027",
      }),
      ALLOWED_ORIGINS: bindings.text("https://2027.watch,https://www.2027.watch,https://sorryaboutyourcats.github.io"),
      ADMIN_TOKEN: bindings.secret(),
      IP_SALT: bindings.secret(),
    },
  },
});
