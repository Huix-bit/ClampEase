import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // `npm run dev:lan` sets this so a phone on the same Wi-Fi may load dev assets.
  ...(process.env.CLAMPEASE_LAN_HOST ? { allowedDevOrigins: [process.env.CLAMPEASE_LAN_HOST] } : {}),
  // Old admin section URLs after the navigation regroup; query strings are kept.
  async redirects() {
    return [
      { source: "/admin/vehicles", destination: "/admin/clamps", permanent: false },
      { source: "/admin/release", destination: "/admin/clamps/release", permanent: false },
      { source: "/admin/inventory", destination: "/admin/clamps/inventory", permanent: false },
      { source: "/admin/staff", destination: "/admin/management/staff", permanent: false },
      { source: "/admin/fine-types", destination: "/admin/management/fine-types", permanent: false },
      { source: "/admin/activity", destination: "/admin/management/activity", permanent: false },
      { source: "/admin/management", destination: "/admin/management/staff", permanent: false },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
