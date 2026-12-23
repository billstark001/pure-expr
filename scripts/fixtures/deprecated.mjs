import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { setImmediate } from 'node:timers/promises'

const paths = [
  ['pure-expr/expr', 'pure-expr'],
  ['pure-expr/expr/call-permission', 'pure-expr/call-permission'],
  ['pure-expr/expr/embedded', 'pure-expr/embedded'],
]

const warnings = []
process.on('warning', (warning) => {
  if (warning.code === 'PURE_EXPR_DEPRECATED_IMPORT') warnings.push(warning)
})

for (const load of [(path) => import(path), createRequire(import.meta.url)]) {
  for (const [deprecated, replacement] of paths) {
    const current = await load(replacement)
    const legacy = await load(deprecated)
    assert.equal(await load(deprecated), legacy)
    assert.deepEqual(Object.keys(legacy).sort(), Object.keys(current).sort())
    for (const key of Object.keys(current)) assert.equal(legacy[key], current[key])

    // Node delivers warnings on the next tick, including with --no-warnings.
    await setImmediate()
    assert.equal(warnings.length, 1)
    const warning = warnings.pop()
    assert.equal(warning.name, 'DeprecationWarning')
    assert.ok(warning.message.includes(`"${deprecated}"`))
    assert.ok(warning.message.includes(`"${replacement}"`))
  }
}
