// Bundles the API for production: dist/server.js and dist/cli.js, plus dist/migrations.
// Workspace packages (@aghora/shared, TypeScript source) are bundled in; npm dependencies
// stay external and are installed in the runtime image (production deps only).
import { cp, readFile, rm } from 'node:fs/promises';
import { build } from 'esbuild';

const pkg = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
const external = Object.entries(pkg.dependencies)
  .filter(([, version]) => !version.startsWith('workspace:'))
  .map(([name]) => name);

await rm('dist', { recursive: true, force: true });
await build({
  entryPoints: ['src/server.ts', 'src/cli.ts'],
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external,
  sourcemap: true,
  logLevel: 'info',
});
await cp('src/db/migrations', 'dist/migrations', { recursive: true });
