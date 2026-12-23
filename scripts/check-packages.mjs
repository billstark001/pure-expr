import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const cwd = mkdtempSync(join(tmpdir(), 'pure-expr-consumer-'))
const consumer = { cwd, stdio: 'inherit' }

try {
  for (const name of ['pure-expr', 'template']) {
    execFileSync('pnpm', ['pack', '--silent', '--out', join(cwd, `${name}.tgz`)], {
      cwd: `packages/${name}`,
      stdio: 'inherit',
    })
  }

  // Install outside the workspace so the tests see only the files that would ship.
  const dependencies = {
    'pure-expr': 'file:pure-expr.tgz',
    '@pure-expr/template': 'file:template.tgz',
  }
  const overrides = {
    'pure-expr': dependencies['pure-expr'],
    '@types/estree': `link:${resolve('packages/pure-expr/node_modules/@types/estree')}`,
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
  const template = require('@pure-expr/template/package.json')
  assert.equal(template.dependencies['pure-expr'], `^${core.version}`)
  assert.throws(() => require.resolve('pure-expr/template'), {
    code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
  })

  // Compile the same TypeScript consumer once per entrypoint format, then run both.
  for (const file of ['consumer.mts', 'consumer.cts']) {
    copyFileSync('scripts/fixtures/consumer.ts', join(cwd, file))
  }
  execFileSync(
    'tsc',
    ['--strict', '--module', 'nodenext', 'consumer.mts', 'consumer.cts'],
    consumer,
  )
  execFileSync(process.execPath, ['--throw-deprecation', 'consumer.mjs'], consumer)
  execFileSync(process.execPath, ['--throw-deprecation', 'consumer.cjs'], consumer)

  copyFileSync('scripts/fixtures/deprecated.mjs', join(cwd, 'deprecated.mjs'))
  execFileSync(process.execPath, ['--no-warnings', 'deprecated.mjs'], consumer)
  console.log('Packed entrypoints, declarations and deprecation warnings passed.')
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
