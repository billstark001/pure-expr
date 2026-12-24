import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { compileSchema } from '@pure-expr/zod'
import { generate } from 'astring'

// Execute the printed expression in a native Zod module in the temporary consumer.
// Only this fixed fixture is used as source for the module.
const compiled = compileSchema(`
  z.strictObject({
    code: z.string().length(2),
    counts: z.int().nonnegative().array().min(2).max(2),
    role: z.literal('viewer').or(z.literal('editor')).default('viewer')
  })
`)
writeFileSync(
  new URL('./native-schema.mjs', import.meta.url),
  `import { z } from 'zod'\nexport default ${generate(compiled.toESTree())}\n`,
)
const { default: native } = await import('./native-schema.mjs')

const input = { code: 'AB', counts: [0, 2] }
assert.deepEqual(native.parse(input), { ...input, role: 'viewer' })
for (const valid of [input, { ...input, role: 'editor' }]) {
  assert.deepEqual(compiled.parse(valid), native.parse(valid))
}

function checkIssues(invalid) {
  const expected = native.safeParse(invalid)
  const actual = compiled.safeParse(invalid)
  assert.equal(expected.success, false)
  assert.equal(actual.success, false)
  assert.deepEqual(actual.error.issues, expected.error.issues)
  return actual.error.issues
}

for (const invalid of [
  { code: 'A', counts: [1] },
  { code: 'ABC', counts: [1, 2, 3] },
]) {
  const issues = checkIssues(invalid)
  assert.deepEqual(
    issues.map((issue) => issue.exact),
    [true, undefined],
  )
}
checkIssues({ ...input, counts: [-1, 1.5] })
checkIssues({ ...input, role: 'owner' })
checkIssues({ ...input, extra: true })
