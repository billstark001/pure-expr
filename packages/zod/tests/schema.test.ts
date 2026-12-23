import { describe, expect, test, vi } from 'vitest'
import { z } from 'zod'

import { compileSchema, type SchemaDefinition, SchemaError } from '../src/index.js'

const userSource = `
  z.strictObject({
    name: z.string().min(1).max(100),
    age: z.number().int().min(0).optional(),
    role: z.enum(['admin', 'editor', 'viewer']).default('viewer'),
    tags: z.array(z.string()).max(2),
    'display-name': z.string().nullable().optional(),
  }).describe('User')
`

describe('compiled document schemas', () => {
  test('uses native boolean validation only after JSON preflight for schemas without defaults', () => {
    const schema = compileSchema('z.object({ name: z.string().nonempty() })')
    const check = vi.spyOn(schema.toZod(), 'validate')
    const parse = vi.spyOn(schema.toZod(), 'safeParse')
    expect(schema.validate({ name: undefined })).toBe(false)
    expect(check).not.toHaveBeenCalled()
    expect(schema.validate({ name: '' })).toBe(false)
    expect(schema.validate({ name: 'Ada' })).toBe(true)
    expect(check).toHaveBeenCalledTimes(2)
    expect(parse).not.toHaveBeenCalled()
  })

  test('matches safeParse acceptance on JSON and non-JSON values across schema types', () => {
    const values = [
      null,
      undefined,
      0,
      -1,
      2.5,
      Infinity,
      '',
      'ok',
      false,
      {},
      { x: 3 },
      { x: null },
      [],
      ['ok'],
      ['ok', true],
      [1, 0],
      [1, -1],
      { a: 'ok' },
      { x: 'bad' },
    ]
    for (const source of [
      'z.int().nonnegative()',
      'z.string().optional().or(z.boolean())',
      'z.object({ x: z.number().nullish() })',
      'z.array(z.int().nonnegative())',
      'z.tuple([z.string().optional(), z.boolean().default(false)])',
      'z.record(z.string(), z.string())',
      'z.object({ x: z.int().default(1) })',
    ]) {
      const schema = compileSchema(source)
      for (const value of values) {
        expect(schema.validate(value), source).toBe(schema.safeParse(value).success)
      }
    }
  })

  test('reuses a validator without mutating the input', () => {
    const user = compileSchema(userSource)
    const initial = Object.freeze({ name: 'Ada', tags: [] })
    expect(user.parse(initial)).toEqual({ ...initial, role: 'viewer' })
    expect(initial).not.toHaveProperty('role')
    const next = { name: 'Lin', age: 0, tags: ['a'], 'display-name': null, role: 'editor' }
    expect(user.safeParse(next)).toEqual({ success: true, data: next })
    expect(user.toZod()).toBeInstanceOf(z.ZodObject)
    expect(user.toZod().description).toBe('User')
    expect(user.toZod().parse(initial)).toEqual(user.parse(initial))
  })

  test('preserves Zod errors and nested field paths', () => {
    const user = compileSchema(userSource)
    const invalid = { name: '', tags: ['ok', false], age: '27' }
    const result = user.safeParse(invalid)
    if (result.success) throw new Error('Expected invalid user')
    expect(result.error).toBeInstanceOf(z.ZodError)
    expect(result.error.issues.map((issue) => issue.path)).toEqual([['name'], ['age'], ['tags', 1]])
    expect(() => user.parse(invalid)).toThrow(z.ZodError)
  })

  test.each(['object', 'strictObject'])(
    'rejects unknown keys for z.%s, including nested ones',
    (method) => {
      const schema = compileSchema(
        `z.${method}({ settings: z.${method}({ active: z.boolean() }) })`,
      )
      expect(schema.safeParse({ settings: { active: true, extra: 1 } }).success).toBe(false)
      expect(schema.safeParse({ settings: { active: true }, extra: 1 }).success).toBe(false)
      expect(schema.safeParse({ settings: { active: true } }).success).toBe(true)
    },
  )

  test('saves a normalized JSON definition and revalidates it after a round trip', () => {
    const user = compileSchema(userSource)
    const saved = JSON.parse(JSON.stringify(user.definition))
    expect(saved).toMatchObject({
      type: 'object',
      description: 'User',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 100 },
        age: { type: 'optional', inner: { type: 'number', integer: true, min: 0 } },
      },
    })
    const restored = compileSchema(saved)
    expect(restored.definition).toEqual(user.definition)
    saved.properties.name.minLength = 8
    expect(restored.parse({ name: 'Ada', tags: [] })).toMatchObject({ role: 'viewer' })
    expect(restored.safeParse({ name: 'Ada', tags: [], role: 'owner' }).success).toBe(false)
    expect(compileSchema(saved).safeParse({ name: 'Ada', tags: [] }).success).toBe(false)
  })

  test('accepts a definition authored without source', () => {
    const definition: SchemaDefinition = {
      type: 'object',
      properties: {
        status: { type: 'literal', value: 'paid' },
        amount: { type: 'number', positive: true, max: 100 },
      },
    }
    const invoice = compileSchema(definition)
    expect(invoice.safeParse({ status: 'paid', amount: 100 }).success).toBe(true)
    expect(invoice.safeParse({ status: 'paid', amount: 0 }).success).toBe(false)
  })

  test('supports arrays, tuples, string-keyed records and unions', () => {
    const schema = compileSchema(`
      z.record(z.string(), z.tuple([
        z.union([z.literal(-1), z.null()]),
        z.array(z.number().int().positive()).length(2)
      ]))
    `)
    const rows = { left: [-1, [1, 2]], right: [null, [3, 4]] }
    expect(schema.parse(rows)).toEqual(rows)
    for (const invalid of [
      [0, [1, 2]],
      [null, [1]],
      [-1, [0, 1]],
      [-1, [1, 1.5]],
      [-1, [1, 2], 3],
    ]) {
      expect(schema.safeParse({ left: invalid }).success).toBe(false)
    }
    expect(compileSchema('z.tuple([])').parse([])).toEqual([])
  })

  test('rejects tuple output that cannot round-trip through JSON', () => {
    const schema = compileSchema('z.tuple([z.string().optional(), z.boolean().default(true)])')
    expect(schema.safeParse([]).success).toBe(false)
    expect(schema.validate([])).toBe(false)
    expect(schema.validate(['ok'])).toBe(true)
    expect(schema.parse(['ok'])).toEqual(['ok', true])
  })

  test('selects branches with literal and enum discriminators', () => {
    const schema = compileSchema(`z.discriminatedUnion("kind", [
      z.object({kind: z.literal("text"), text: z.string()}),
      z.object({kind: z.enum(["x", "y"]), value: z.number().min(-1.5).max(2)})
    ])`)
    expect(schema.safeParse({ kind: 'text', text: 'ok' }).success).toBe(true)
    expect(schema.safeParse({ kind: 'y', value: -1.5 }).success).toBe(true)
    expect(schema.safeParse({ kind: 'x', text: 'unexpected' }).success).toBe(false)
    expect(schema.safeParse({ kind: 'z', value: 1 }).success).toBe(false)
  })

  test('combines repeated bounds and keeps nullable distinct from optional', () => {
    const schema = compileSchema(`z.object({
      a: z.string().min(2).min(1).max(3).max(6),
      b: z.number().min(0).min(-1).max(3).max(5).nullable(),
      c: z.string().length(2).optional(),
      d: z.boolean().default(false)
    })`)
    expect(schema.parse({ a: 'ok', b: null })).toEqual({ a: 'ok', b: null, d: false })
    for (const row of [
      { a: 'a', b: 1 },
      { a: 'four', b: 1 },
      { a: 'ok' },
      { a: 'ok', b: -1 },
      { a: 'ok', b: 4 },
      { a: 'ok', b: 1, c: null },
    ]) {
      expect(schema.safeParse(row).success).toBe(false)
    }
  })
})

describe('schema errors', () => {
  test.each([
    'z.string().min(4).max(3)',
    'z.number().min(0).max(-1)',
    'z.number().positive().max(0)',
    'z.number().int().positive().max(0.5)',
    'z.number().int().min(0.1).max(0.9)',
    'z.number().int().min(1e18)',
    'z.object({toString: z.string().optional()})',
    'z.array(z.null()).min(3).length(2)',
    'z.string().min(2).default("a")',
    'z.enum(["a", "b"]).default("c")',
    'z.enum(["x", "x"])',
    'z.union([z.boolean()])',
    'z.discriminatedUnion("kind", [z.string(), z.boolean()])',
    'z.discriminatedUnion("kind", [z.object({}), z.object({kind: z.literal(1)})])',
    'z.discriminatedUnion("kind", [z.object({kind: z.literal("x")}), z.object({kind: z.enum(["x","y"])})])',
  ])('rejects %s at compile time', (source) => {
    expect(() => compileSchema(source)).toThrow(SchemaError)
  })

  test('includes the source position for unsupported methods', () => {
    expect(() => compileSchema('z.string()\n  .transform(fn)')).toThrow('2:4')
  })
})
