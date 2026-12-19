import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  env: {
    // Printing goes through the Pawie print service, so it works locally and on
    // Vercel alike. The print button only shows when the service is set up.
    // PRINT_PIN is required too: without it printing stays off. Only this
    // yes/no reaches the browser, never the PIN or the API key.
    PRINTING_ENABLED: [
      "PAWIE_URL",
      "BUSINESS_ID",
      "BRANCH_ID",
      "PAWIE_API_KEY",
      "PRINTER_ID",
      "PRINT_PIN",
    ].every((name) => process.env[name]?.trim())
      ? "true"
      : "false",
  },
  cacheComponents: true,
  partialPrefetching: true,
};

export default nextConfig;
