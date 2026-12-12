import path from "node:path";
import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

const nextConfig: NextConfig = {
  output: "export",
  basePath: isProd ? "/book-tracker" : "",
  images: { unoptimized: true },
  turbopack: {
    // Repo root, so lib/honors.ts can import ../data/award_catalog.json
    // (the one award catalog shared with the Python scripts).
    root: path.join(__dirname, ".."),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
