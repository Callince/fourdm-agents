import type { NextConfig } from "next";

const security = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  // Shared code installed from ../fourdm-core as TypeScript source.
  transpilePackages: ["@fourdm/core"],
  poweredByHeader: false,
  devIndicators: false,
  // Preview builds made while slices are still being written: CGM_BUILD_LOOSE=1 skips the type gate. Never set for a release build.
  typescript: { ignoreBuildErrors: process.env.CGM_BUILD_LOOSE === "1" },
  async headers() {
    return [
      { source: "/:path*", headers: security },
      // The dashboard must never be framed by another site; the SDK and collector are cross-origin by design.
      { source: "/((?!c/|s/|demo/|api/ingest/).*)", headers: [{ key: "X-Frame-Options", value: "SAMEORIGIN" }] },
    ];
  },
};

export default nextConfig;
