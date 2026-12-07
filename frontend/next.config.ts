import type { NextConfig } from "next";

const backendUrl = process.env.BACKEND_API_URL?.replace(/\/+$/, "");

if (process.env.NODE_ENV === "production" && !backendUrl) {
  throw new Error("BACKEND_API_URL is required in production");
}

const nextConfig: NextConfig = {
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${backendUrl ?? "http://localhost:4000"}/api/:path*`,
      },
      {
        source: "/ws",
        destination: `${backendUrl ?? "http://localhost:4000"}/ws`,
      },
    ];
  },
  turbopack: {
    root: process.cwd(),
  },
};

export default nextConfig;
