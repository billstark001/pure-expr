import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'

import {
  parseBindingPattern,
  parseExpression,
  parseIterationClause,
  scanBindingPattern,
  scanExpression,
} from '../packages/pure-expr/dist/esm/index.js'

const SAMPLE_COUNT = 7

const stopAtOf = ({ token, depth }) =>
  depth === 0 && token.kind === 'identifier' && token.value === 'of'

const cases = [
  {
    name: 'strict expression parse',
    iterations: 60_000,
    run: () => parseExpression('user?.profile.items[0]?.label ?? fallback'),
  },
  {
    name: 'complete expression scan',
    iterations: 60_000,
    run: () => scanExpression('user?.profile.items[0]?.label ?? fallback'),
  },
  {
    name: 'host interpolation scan',
    iterations: 80_000,
    run: () =>
      scanExpression('You are $user.profile.name, welcome!', {
        start: 8,
        profile: 'interpolation',
      }),
  },
  {
    name: 'incomplete rollback scan',
    iterations: 80_000,
    run: () => scanExpression('user.profile.name +', { incomplete: 'rollback' }),
  },
  {
    name: 'binding pattern parse',
    iterations: 55_000,
    run: () => parseBindingPattern('{ id, values: [first, ...rest], limit = fallback }'),
  },
  {
    name: 'binding before of scan',
    iterations: 65_000,
    run: () => scanBindingPattern('[item, index] of entries', { boundary: stopAtOf }),
  },
  {
    name: 'iteration clause parse',
    iterations: 45_000,
    run: () => parseIterationClause('[item, index] of entries.filter(active)'),
  },
]

for (const size of [400, 800, 1600]) {
  const source = Array(size).fill('x').join(',')
  assert.equal(parseExpression(source).expressions.length, size)
  cases.push({
    name: `sequence ${size}`,
    iterations: Math.ceil(48_000 / size),
    run: () => parseExpression(source),
  })
}

// One operation scans every position in one document, including the first
// scan. Alternate documents so setup work cannot disappear during warmup.
function documentCase(size, expression, locations, boundary) {
  const line = expression + '\n'
  const documents = ['A', 'B'].map((prefix) => prefix + '\n' + line.repeat(size))
  let documentIndex = 0
  const run = () => {
    const source = documents[documentIndex++ % documents.length]
    let checksum = 0
    for (let i = 0; i < size; i++) {
      const start = 2 + i * line.length
      const scan = scanExpression(source, { start, profile: 'interpolation', locations, boundary })
      checksum += scan.end - start
      if (locations) checksum += scan.expression.loc.start.line
    }
    return checksum
  }
  const expected = size * expression.length + (locations ? (size * (size + 3)) / 2 : 0)
  assert.equal(run(), expected)
  const mode = boundary ? 'line' : expression === '$x' ? 'auto' : 'member'
  return {
    name: `doc ${size} ${mode}${locations ? ' loc' : ''}`,
    iterations: Math.max(4, Math.ceil(6400 / size)),
    run,
    expected,
  }
}

const lineBoundary = ({ source, previousToken }) => source[previousToken.end] === '\n'
for (const size of [200, 400, 800]) {
  for (const locations of [false, true]) {
    cases.push(documentCase(size, '$x', locations))
  }
}
for (const locations of [false, true]) {
  cases.push(documentCase(800, '$x', locations, lineBoundary))
  cases.push(documentCase(400, '$user.items[0].id', locations))
}

function median(values) {
  const sorted = values.slice().sort((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)]
}

function measure(benchmarkCase) {
  const warmup = Math.min(2_000, Math.ceil(benchmarkCase.iterations / 2))
  for (let index = 0; index < warmup; index += 1) benchmarkCase.run()

  const samples = []
  for (let sample = 0; sample < SAMPLE_COUNT; sample += 1) {
    const startedAt = performance.now()
    let last
    for (let index = 0; index < benchmarkCase.iterations; index += 1) last = benchmarkCase.run()
    samples.push(performance.now() - startedAt)
    if (benchmarkCase.expected !== undefined) assert.equal(last, benchmarkCase.expected)
  }

  const elapsedMs = median(samples)
  return {
    elapsedMs,
    operationsPerSecond: benchmarkCase.iterations / (elapsedMs / 1_000),
  }
}

const rows = cases.map((benchmarkCase) => ({
  name: benchmarkCase.name,
  iterations: benchmarkCase.iterations,
  ...measure(benchmarkCase),
}))

console.log('parser and scanner throughput benchmark')
console.log(`node ${process.version}; median of ${SAMPLE_COUNT} samples`)
console.log('doc cases report whole documents per second, including every scan')
console.log('')
console.log(
  `${'case'.padEnd(28)}${'iterations'.padStart(12)}${'ops/s'.padStart(16)}${'us/op'.padStart(14)}${'sample ms'.padStart(14)}`,
)
console.log('-'.repeat(84))
for (const row of rows) {
  console.log(
    `${row.name.padEnd(28)}${row.iterations.toLocaleString('en-US').padStart(12)}${Math.round(
      row.operationsPerSecond,
    )
      .toLocaleString('en-US')
      .padStart(
        16,
      )}${(1_000_000 / row.operationsPerSecond).toFixed(3).padStart(14)}${row.elapsedMs.toFixed(1).padStart(14)}`,
  )
}
