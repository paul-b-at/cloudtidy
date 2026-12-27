import { join } from 'node:path';
import type { NextConfig } from 'next';

// Static files only: src/web/server.ts delivers them, and nothing of Next.js runs on the Mac.
export default {
  output: 'export',
  generateBuildId: () => 'cloudtidy', // the same source gives the same files
  typescript: { ignoreBuildErrors: true }, // `bun run typecheck` looks at them
  turbopack: { root: join(import.meta.dirname, '..') },
} satisfies NextConfig;
