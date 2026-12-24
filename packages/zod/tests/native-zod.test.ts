import { generate } from 'astring'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'

import { compileSchema, compileSchemaAst } from '../src/index.js'

// Use hand-written Zod schemas as the oracle, independent of the compiler's lowering.
function compare(source: string, native: z.ZodType, inputs: unknown[]) {
  const original = compileSchema(source)
  const tree = original.toESTree()
  for (const schema of [
    original,
    compileSchema(JSON.parse(JSON.stringify(original.definition))),
    compileSchemaAst(JSON.parse(JSON.stringify(tree))),
    compileSchema(generate(tree)),
  ]) {
    expect(schema.definition).toStrictEqual(original.definition)
    expect(schema.toESTree()).toStrictEqual(tree)
    expect(schema.toZod().meta()).toStrictEqual(native.meta())
    for (const io of ['input', 'output'] as const)
      expect(schema.toJSONSchema({ io })).toStrictEqual(z.toJSONSchema(native, { io }))
    for (const input of inputs) {
      const expected = native.safeParse(input)
      const result = schema.safeParse(input)
      expect(schema.validate(input)).toBe(expected.success)
      expect(result.success).toBe(expected.success)
      expect(result.data).toStrictEqual(expected.data)
      expect(result.error?.issues).toStrictEqual(expected.error?.issues)
    }
  }
}

describe('native Zod object behavior', () => {
  const shape = { child: z.object({ id: z.int() }) }
  const fields = '{child:z.object({id:z.int()})}'
  test.each([
    [`z.object(${fields})`, z.object(shape)],
    [`z.strictObject(${fields})`, z.strictObject(shape)],
    [`z.looseObject(${fields})`, z.looseObject(shape)],
    [`z.object(${fields}).strict()`, z.strictObject(shape)],
    [`z.strictObject(${fields}).strip()`, z.object(shape)],
    [`z.strictObject(${fields}).loose()`, z.looseObject(shape)],
    [`z.object(${fields}).strict().passthrough()`, z.looseObject(shape)],
  ] as const)('handles unknown keys in %s', (source, native) => {
    compare(source, native, [
      { child: { id: 1, extra: 'inner' } },
      { child: { id: 1, extra: 'inner' }, extra: 'outer' },
      { child: { id: false }, extra: true },
    ])
  })

  const base = z
    .object({ a: z.string().describe('field'), b: z.int(), c: z.boolean() })
    .meta({ title: 'base' })
    .describe('original')
  const source = `z.object({a:z.string().describe("field"),b:z.int(),c:z.boolean()})
    .meta({title:"base"}).describe("original")`
  test.each([
    ['pick({b:true,a:true})', base.pick({ b: true, a: true })],
    ['omit({c:true})', base.omit({ c: true })],
    ['partial({a:true})', base.partial({ a: true })],
  ] as const)('matches field order and metadata after .%s', (chain, native) => {
    compare(`${source}.${chain}`, native, [{}, { b: 1, c: true }, { a: 'A', b: 1, c: true }])
  })

  test('keeps refinements when extending a shape or replacing a field with safeExtend', () => {
    const refined = z.object({ n: z.number() }).refine((row) => row.n > 0, 'positive')
    const expression = 'z.object({n:z.number()}).refine(row=>row.n>0,"positive")'
    compare(expression + '.extend({name:z.string()})', refined.extend({ name: z.string() }), [
      { n: 0, name: 'A' },
      { n: 1 },
      { n: 1, name: 'A' },
    ])
    compare(expression + '.safeExtend({n:z.int()})', refined.safeExtend({ n: z.int() }), [
      { n: 0 },
      { n: 1.5 },
      { n: 2 },
    ])
  })

  // Mirrors the basic refinement case in Zod's v4/classic/tests/refine.test.ts.
  test('accepts a truthy field value returned by a refinement', () => {
    compare(
      'z.object({first:z.string(),second:z.string()}).partial().strict().refine(r=>r.first||r.second,"required")',
      z
        .object({ first: z.string(), second: z.string() })
        .partial()
        .strict()
        .refine((r) => r.first || r.second, 'required'),
      [{}, { first: '' }, { first: 'A' }, { first: '', second: 'B' }],
    )
  })
})

test('preserves repeated checks, exact flags and issue order before an integer check', () => {
  compare('z.number().positive().min(2).int()', z.number().positive().min(2).int(), [-1.2, 1, 2])
  compare('z.string().min(1).min(2).max(2)', z.string().min(1).min(2).max(2), ['', 'ok', 'abc'])
})

test('default returns its fallback directly, while prefault runs the inner schema', () => {
  const item = z.object({ x: z.int().default(1).optional() })
  const expression = 'z.object({x:z.int().default(1).optional()})'
  compare(
    `z.object({direct:${expression}.default({}),parsed:${expression}.prefault({})})`,
    z.object({ direct: item.default({}), parsed: item.prefault({}) }),
    [{}, { direct: {}, parsed: {} }, { direct: { x: 'bad' } }],
  )
  compare(
    'z.object({x:z.string().min(1).default("")})',
    z.object({ x: z.string().min(1).default('') }),
    [{}, { x: '' }],
  )
  compare(
    'z.object({x:z.string().min(1).prefault("")})',
    z.object({ x: z.string().min(1).prefault('') }),
    [{}, { x: 'ok' }],
  )
})

test('retains checks after refinement and honors abort options', () => {
  compare(
    "z.string().refine(x=>x.length>1,{error:'short',abort:true}).min(3).max(2)",
    z
      .string()
      .refine((x) => x.length > 1, { error: 'short', abort: true })
      .min(3)
      .max(2),
    ['', 'x', 'xx', 'xxx'],
  )
  compare(
    'z.number().min(2,{abort:true}).positive().int()',
    z.number().min(2, { abort: true }).positive().int(),
    [-1.2, -1, 0, 3],
  )
  compare(
    'z.object({a:z.int().optional()}).required()',
    z.object({ a: z.int().optional() }).required(),
    [{}, { a: 1 }],
  )
})

test('uses the native key schema, literal set, and union semantics', () => {
  compare('z.record(z.string().min(2),z.int())', z.record(z.string().min(2), z.int()), [
    {},
    { a: 1 },
    { ab: 0 },
    { ab: '' },
  ])
  compare('z.record(z.enum(["a","b"]),z.string())', z.record(z.enum(['a', 'b']), z.string()), [
    {},
    { a: 'A', b: 'B' },
    { a: 'A', b: 4 },
  ])
  compare('z.record(z.number(),z.string())', z.record(z.number(), z.string()), [
    {},
    { '1': 'A' },
    { a: 'A' },
  ])
  compare('z.literal(["x","y",1])', z.literal(['x', 'y', 1]), ['x', 'z', 1])
  compare('z.enum(["a","a"])', z.enum(['a', 'a']), ['a', 'b'])
  compare('z.enum([])', z.enum([]), [null, ''])
  compare('z.union([z.int()])', z.union([z.int()]), [1, 1.1, ''])
  compare(
    'z.discriminatedUnion("tag",[z.object({tag:z.literal(["x","y"])}),z.object({tag:z.literal("a").or(z.literal("b"))})])',
    z.discriminatedUnion('tag', [
      z.object({ tag: z.literal(['x', 'y']) }),
      z.object({ tag: z.literal('a').or(z.literal('b')) }),
    ]),
    [{ tag: 'x' }, { tag: 'a' }, { tag: 'b' }, { tag: 'c' }, {}],
  )
})

test('keeps non-JSON exhaustive record output outside the document API', () => {
  const schema = compileSchema('z.record(z.enum(["x"]),z.string().optional())')
  expect(schema.toZod().parse({})).toStrictEqual({ x: undefined })
  expect(schema.validate({})).toBe(false)
  expect(schema.safeParse({}).error?.issues[0].message).toContain('Invalid parsed output')
})
