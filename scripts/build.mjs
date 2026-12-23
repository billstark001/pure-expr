import { readFile, rm, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

import { build } from 'esbuild'

// Each workspace package runs this script from its own directory.
const manifest = JSON.parse(await readFile('package.json', 'utf8'))
const entryPoints = Object.values(manifest.exports)
  .filter((entry) => entry.import)
  .map((entry) => join('src', relative('dist/esm', entry.import)).replace(/\.js$/, '.ts'))

const sharedOptions = {
  // The root test config maps package names to sources, which would inline dependencies.
  tsconfig: 'tsconfig.build.json',
  outbase: 'src',
  // Preserve ** so the evaluator can use native BigInt exponentiation.
  target: 'es2016',
  platform: 'neutral',
  sourcemap: true,
}

// JS-only benchmark builds should leave the declaration output intact.
for (const dir of ['dist/esm', 'dist/cjs']) {
  await rm(dir, { recursive: true, force: true })
}

await Promise.all([
  build({
    ...sharedOptions,
    entryPoints,
    outdir: 'dist/esm',
    format: 'esm',
    bundle: true,
    packages: 'external',
    splitting: true,
    chunkNames: 'chunks/[name]-[hash]',
  }),
  // CommonJS has no bundle splitting. Preserve the module graph so all entrypoints
  // share the same error constructors and evaluation environment symbols.
  build({
    ...sharedOptions,
    entryPoints: ['src/**/*.ts'],
    outdir: 'dist/cjs',
    format: 'cjs',
  }),
])
await writeFile('dist/cjs/package.json', '{"type":"commonjs"}\n')
