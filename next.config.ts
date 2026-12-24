import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Task 13: the trailer's MP4 is made on our server with a static ffmpeg build, and a movie's soundtrack is cut to its
  // length with it before composing (src/lib/music-fit.ts). The package stays a plain Node
  // module (it finds its binary next to itself), and the binary, which nothing imports, is shipped with the routes
  // that run it.
  serverExternalPackages: ["ffmpeg-static"],
  outputFileTracingIncludes: {
    "/api/trailer": ["./node_modules/ffmpeg-static/ffmpeg"],
    "/api/cron": ["./node_modules/ffmpeg-static/ffmpeg"],
    "/api/production/hook": ["./node_modules/ffmpeg-static/ffmpeg"],
    "/api/studio/orders": ["./node_modules/ffmpeg-static/ffmpeg"],
    "/api/studio/sample": ["./node_modules/ffmpeg-static/ffmpeg"],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
