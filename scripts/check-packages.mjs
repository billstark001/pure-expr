import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const cwd = mkdtempSync(join(tmpdir(), 'pure-expr-consumer-'))
const consumer = { cwd, stdio: 'inherit' }

try {
  for (const name of ['pure-expr', 'template', 'zod']) {
    execFileSync('pnpm', ['pack', '--silent', '--out', join(cwd, `${name}.tgz`)], {
      cwd: `packages/${name}`,
      stdio: 'inherit',
    })
  }

  // Install outside the workspace so the tests see only the files that would ship.
  const dependencies = {
    'pure-expr': 'file:pure-expr.tgz',
    '@pure-expr/template': 'file:template.tgz',
    '@pure-expr/zod': 'file:zod.tgz',
    '@types/estree': `link:${resolve('packages/pure-expr/node_modules/@types/estree')}`,
    astring: `link:${resolve('node_modules/astring')}`,
    zod: `link:${resolve('packages/zod/node_modules/zod')}`,
  }
  const overrides = {
    'pure-expr': dependencies['pure-expr'],
    '@types/estree': dependencies['@types/estree'],
    zod: dependencies.zod,
  }
  const manifest = join(cwd, 'package.json')
  writeFileSync(manifest, JSON.stringify({ private: true, dependencies }))
  writeFileSync(join(cwd, 'pnpm-workspace.yaml'), JSON.stringify({ overrides }))
  execFileSync(
    'pnpm',
    ['install', '--offline', '--ignore-scripts', '--no-frozen-lockfile'],
    consumer,
  )

  const require = createRequire(manifest)
  const core = require('pure-expr/package.json')
  for (const name of ['template', 'zod']) {
    const addon = require(`@pure-expr/${name}/package.json`)
    assert.equal(addon.dependencies['pure-expr'], `^${core.version}`)
    assert.equal(core.dependencies[addon.name], undefined)
    assert.throws(() => require.resolve(`pure-expr/${name}`), {
      code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
    })
  }
  assert.equal(core.dependencies.zod, undefined)

  // Run the external generator with consumer-only tools, then check the inferred types.
  const schemaPackage = require('@pure-expr/zod/package.json')
  for (const tool of ['ajv', 'astring', 'typescript', 'zod-to-ts']) {
    assert.equal(schemaPackage.dependencies[tool], undefined)
  }
  // A printer may trust Literal.raw verbatim. Check the printed text as data before
  // using the same printer in the example below.
  const { compileSchema } = require('@pure-expr/zod')
  const { generate } = require('astring')
  const key = 'quoted "label"\nnext line'
  const escaped = compileSchema({
    type: 'object',
    properties: { [key]: { type: 'literal', value: key } },
  })
  assert.deepEqual(compileSchema(generate(escaped.toESTree())).definition, escaped.definition)

  for (const file of ['generate.mjs', 'verify.ts']) {
    copyFileSync(`examples/zod-types/${file}`, join(cwd, file))
  }
  writeFileSync(join(cwd, 'user.ts'), execFileSync(process.execPath, ['generate.mjs'], { cwd }))

  // Compile the same TypeScript consumer once per entrypoint format, then run both.
  for (const file of ['consumer.mts', 'consumer.cts']) {
    copyFileSync('scripts/fixtures/consumer.ts', join(cwd, file))
  }
  execFileSync(
    'tsc',
    ['--strict', '--module', 'nodenext', 'consumer.mts', 'consumer.cts', 'verify.ts'],
    consumer,
  )
  execFileSync(process.execPath, ['verify.js'], consumer)
  execFileSync(process.execPath, ['--throw-deprecation', 'consumer.mjs'], consumer)
  execFileSync(process.execPath, ['--throw-deprecation', 'consumer.cjs'], consumer)

  copyFileSync('scripts/fixtures/zod-interop.mjs', join(cwd, 'zod-interop.mjs'))
  execFileSync(process.execPath, ['zod-interop.mjs'], consumer)
  copyFileSync('scripts/fixtures/deprecated.mjs', join(cwd, 'deprecated.mjs'))
  execFileSync(process.execPath, ['--no-warnings', 'deprecated.mjs'], consumer)
  console.log('Packed entrypoints, declarations, generated types and deprecation warnings passed.')
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
