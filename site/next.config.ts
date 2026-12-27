import { join } from 'node:path';
import type { NextConfig } from 'next';

// Static files in out/, for any web server. Under a path of a domain: SITE_PATH=/cloudtidy bun run build:site
export default {
  output: 'export',
  basePath: process.env.SITE_PATH ?? '',
  trailingSlash: true, // imprint/index.html, which every web server finds
  images: { unoptimized: true }, // the pictures are ready as they are
  typescript: { ignoreBuildErrors: true }, // `bun run typecheck` looks at them
  agentRules: false, // no AGENTS.md of its own: CLAUDE.md in the root is enough
  experimental: { agentUpgrade: false },
  turbopack: { root: join(import.meta.dirname, '..') },
} satisfies NextConfig;
