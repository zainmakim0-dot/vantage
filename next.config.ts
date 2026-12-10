import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
    resolveAlias: {
      // See lib/vendor/satellite-pure.js: the package entry pulls in a WASM worker that hangs the build.
      "satellite.js": "./lib/vendor/satellite-pure.js",
    },
  },
};

export default nextConfig;
