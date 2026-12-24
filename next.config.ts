import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: [
    "better-sqlite3",
    "firebase-admin",
    "sharp",
    "@resvg/resvg-js",
    "ffmpeg-static",
    "ffprobe-static",
    "svgo",
    "archiver",
  ],
};

export default nextConfig;
