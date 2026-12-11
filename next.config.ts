import type { NextConfig } from "next";
import { maxPdfBytes } from "./lib/pdf-limits";

const config: NextConfig = {
  experimental: {
    proxyClientMaxBodySize: maxPdfBytes,
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: "http://127.0.0.1:4000/api/:path*" }];
  },
};

export default config;
