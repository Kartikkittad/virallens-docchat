import type { NextConfig } from "next";

const API_URL = process.env.API_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  // The browser only ever talks to this origin; /api is proxied to the Express server.
  // Same origin means the session cookie is first-party and no CORS is needed.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }];
  },
  experimental: {
    proxyTimeout: 5 * 60 * 1000, // long answers stream for a while
    proxyClientMaxBodySize: "35mb", // uploads up to 30 MB
  },
  compress: false, // don't buffer the SSE answer stream
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
