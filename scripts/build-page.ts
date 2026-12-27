/**
 * Builds the page of `cloudtidy open` from web/ into web/dist: bun run build:page
 * The result is part of the repository, so that nobody needs Next.js to use cloudtidy. CI builds it again and compares.
 */
import { cp, mkdir, readdir, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..'),
  web = join(root, 'web'),
  out = join(web, 'out'),
  dist = join(web, 'dist');
for (const old of [join(web, '.next'), out]) await rm(old, { recursive: true, force: true }); // nothing from an earlier build
const build = Bun.spawn([process.execPath, '--bun', join(web, 'node_modules/next/dist/bin/next'), 'build'], {
  cwd: web,
  env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'production' },
  stdout: 'inherit',
  stderr: 'inherit',
});
if (await build.exited) process.exit(1);
await rm(dist, { recursive: true, force: true });
await mkdir(dist);
// the rest is for a server of Next.js: other formats of the same page, and one for wrong addresses
for (const name of ['index.html', 'icon.svg', '_next'])
  await cp(join(out, name), join(dist, name), { recursive: true });

/** What is in the page, with everything it needs itself. Of Next.js only its own code is. */
const licences = new Map<string, string>(),
  needs = async (dir: string, from: string) =>
    Object.keys((await Bun.file(join(dir, 'package.json')).json()).dependencies ?? {}).map(name => ({ name, from })),
  queue = await needs(web, join(web, 'node_modules'));
for (let next = queue.shift(); next; next = queue.shift()) {
  const { name, from } = next;
  if (licences.has(name)) continue;
  const dir = await realpath(join(from, name)),
    pkg = await Bun.file(join(dir, 'package.json')).json(),
    file = (await readdir(dir)).find(f => /^licen[cs]e/i.test(f));
  licences.set(
    name,
    `${name} ${pkg.version} (${pkg.license})\n\n${file ? (await Bun.file(join(dir, file)).text()).trim() : `See ${pkg.homepage ?? pkg.repository?.url}`}`,
  );
  if (name !== 'next') queue.push(...(await needs(dir, resolve(dir, ...name.split('/').map(() => '..')))));
}
await Bun.write(
  join(dist, 'LICENSES.txt'),
  `The page of cloudtidy contains code, fonts and styles of these packages, and components of shadcn/ui (MIT, Copyright (c) 2023 shadcn).\n\n${[
    ...licences,
  ]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, text]) => text)
    .join(`\n\n${'-'.repeat(80)}\n\n`)}\n`,
);
