import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'

import { parseExpression, scanExpression } from '../packages/pure-expr/dist/esm/index.js'

const SAMPLE_COUNT = 7
const cases = [
  ['short', 'a'.repeat(24), 30_000],
  ['ASCII', 'a'.repeat(4096), 1000],
  ['UTF-16', '示例'.repeat(2048), 1000],
  ['sparse escapes', ('a'.repeat(62) + '\\n').repeat(64), 1000],
  ['dense escapes', 'ab\\n'.repeat(1024), 1000],
]

console.log('literal parse and value access benchmark')
console.log(`node ${process.version}; median of ${SAMPLE_COUNT} samples; microseconds per parse`)
console.log('case'.padEnd(26) + 'code units'.padStart(12) + 'us/parse'.padStart(12))
let checksum = 0
for (const [name, body, iterations] of cases) {
  for (const quote of ['"', '`']) {
    const inputs = Array.from({ length: 8 }, (_, i) => quote + body + i + quote)
    const read = (source) => {
      const ast = parseExpression(source)
      return ast.type === 'Literal' ? ast.value : ast.quasis[0].value.cooked
    }
    const expected = body.replaceAll('\\n', '\n')
    for (const [i, source] of inputs.entries()) assert.equal(read(source), expected + i)

    // Read the result so deferred string flattening is included in the measurement.
    const run = (count) => {
      let sum = 0
      for (let i = 0; i < count; i++) {
        const value = read(inputs[i % inputs.length])
        sum += value.charCodeAt(i % value.length)
      }
      checksum += sum
    }
    run(Math.ceil(iterations / 2))
    const samples = []
    for (let i = 0; i < SAMPLE_COUNT; i++) {
      const start = performance.now()
      run(iterations)
      samples.push(((performance.now() - start) * 1000) / iterations)
    }
    const us = samples.sort((a, b) => a - b)[Math.floor(SAMPLE_COUNT / 2)]
    const title = (quote === '"' ? 'string ' : 'template ') + name
    console.log(
      title.padEnd(26) + String(body.length + 1).padStart(12) + us.toFixed(3).padStart(12),
    )
  }
}
assert.ok(checksum > 0)

// Optional V8 diagnostic. Keep only the parsed fragment across collections.
if (global.gc) {
  const heap = () => {
    global.gc()
    return process.memoryUsage().heapUsed
  }
  const extract = (i, quote, raw) => {
    const prefix = 'x'.repeat(256 * 1024) + i
    const source = prefix + quote + 'a'.repeat(32) + i + quote
    const { expression } = scanExpression(source, { start: prefix.length })
    if (expression.type === 'Literal') return raw ? expression.raw : expression.value
    const quasi = expression.quasis[0].value
    return raw ? quasi.raw : quasi.cooked
  }
  for (const quote of ['"', '`']) {
    for (const raw of [false, true]) {
      const before = heap()
      const values = Array.from({ length: 12 }, (_, i) => extract(i, quote, raw))
      const delta = heap() - before
      const expected = 'a'.repeat(32) + '11'
      assert.equal(values.at(-1), raw && quote === '"' ? '"' + expected + '"' : expected)
      const field = raw ? 'raw' : 'decoded'
      console.log(
        `${quote} ${field} retained heap delta (12 × 256 KiB hosts): ${Math.round(delta / 1024)} KiB`,
      )
      values.length = 0
    }
  }
}
