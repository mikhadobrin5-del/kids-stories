import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit and route tests run in Node with no network: every paid provider (fal, Stripe, Resend)
// is mocked or never reached. `server-only` is stubbed, since tests are not a React server bundle.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(new URL("./tests/stubs/server-only.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // A key in the developer's shell must never reach a test: tests set what they need.
    env: {
      FAL_KEY: "",
      STRIPE_SECRET_KEY: "",
      STRIPE_WEBHOOK_SECRET: "",
      RESEND_API_KEY: "",
      B2_KEY_ID: "",
    },
  },
});
