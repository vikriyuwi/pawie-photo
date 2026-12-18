import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  env: {
    // Vercel sets VERCEL=1 while building. Its servers can't reach the booth's
    // printer on the local network, so printing is only offered when the app
    // runs on a machine at the booth (npm run dev or npm start).
    PRINTING_ENABLED: process.env.VERCEL ? "false" : "true",
  },
  cacheComponents: true,
  partialPrefetching: true,
};

export default nextConfig;
