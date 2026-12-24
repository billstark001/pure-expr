import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { compileSchema } from '@pure-expr/zod'
import { generate } from 'astring'

// Execute the printed expression in a native Zod module in the temporary consumer.
// Only this fixed fixture is used as source for the module.
const center = { x: 2, y: 3 }
const compiled = compileSchema(
  `
    z.strictObject({
      code: z.string().length(2),
      counts: z.int().nonnegative().array().min(2).max(2),
      role: z.literal('viewer').or(z.literal('editor')).default('viewer'),
      center: Point.default(CENTER),
      route: z.array(Point).default(ROUTE),
      point: Point.extend({
        label: z.string().min(MIN, { error: issue => 'At least ' + issue.minimum })
      }).refine(v => v.x <= v.y, { error: 'invalid', path: ['y'] }).meta({ widget: 'point' })
    })
  `,
  {
    scope: {
      schemas: { Point: 'z.object({ x: z.number(), y: z.number() })' },
      values: { CENTER: center, ROUTE: [center], MIN: 1 },
    },
  },
)
const source = generate(compiled.toESTree())
assert.deepEqual(compileSchema(source).definition, compiled.definition)
writeFileSync(
  new URL('./native-schema.mjs', import.meta.url),
  `import { z } from 'zod'\nexport default ${source}\n`,
)
const { default: native } = await import('./native-schema.mjs')

const point = { ...center, label: 'P' }
const input = { code: 'AB', counts: [0, 2], point }
for (const validator of [compiled, native]) {
  const first = validator.parse(input)
  const next = validator.parse(input)
  assert.deepEqual(first, { ...input, role: 'viewer', center, route: [center] })
  assert.notEqual(first.center, next.center)
  assert.notEqual(first.route, next.route)
  assert.notEqual(first.route[0], next.route[0])
}
assert.equal(native.shape.point.meta().widget, 'point')
assert.equal(compiled.toJSONSchema().properties.point.widget, 'point')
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
  { ...input, code: 'A', counts: [1] },
  { ...input, code: 'ABC', counts: [1, 2, 3] },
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
const [lengthIssue] = checkIssues({ ...input, point: { ...point, label: '' } })
assert.equal(lengthIssue.message, 'At least 1')
const [rangeIssue] = checkIssues({ ...input, point: { ...point, y: 0 } })
assert.equal(rangeIssue.message, 'invalid')
assert.deepEqual(rangeIssue.path, ['point', 'y'])
