import { parseExpression } from 'pure-expr'
import { describe, expect, test } from 'vitest'

import { compileSchema, compileSchemaAst, parseSchema, SchemaError } from '../src/index.js'

describe('schema aliases', () => {
  test.each([
    ['z.int()', 'z.number().int()'],
    ['z.int().nonnegative().lte(3)', 'z.number().int().min(0).max(3)'],
    ['z.number().gte(-2.5).nonpositive()', 'z.number().min(-2.5).max(0)'],
    ['z.number().min(2).nonnegative().gte(1)', 'z.number().min(2)'],
    ['z.number().max(-2).nonpositive().lte(-1)', 'z.number().max(-2)'],
    ['z.string().nonempty()', 'z.string().min(1)'],
    ['z.string().min(2).nonempty()', 'z.string().min(2)'],
    ['z.boolean().array().nonempty()', 'z.array(z.boolean()).min(1)'],
    ['z.optional(z.string())', 'z.string().optional()'],
    ['z.nullable(z.string())', 'z.string().nullable()'],
    ['z.nullish(z.boolean())', 'z.boolean().nullable().optional()'],
    ['z.boolean().nullish()', 'z.boolean().nullable().optional()'],
    ['z.object({a:z.int()}).strict()', 'z.strictObject({a:z.number().int()})'],
    [
      'z.string().or(z.number()).or(z.null())',
      'z.union([z.union([z.string(), z.number()]), z.null()])',
    ],
  ])('normalizes %s on source and AST paths', (source, canonical) => {
    const parsed = parseSchema(source)
    const expected = compileSchema(canonical)
    expect(parsed.ast).toStrictEqual(parseExpression(source, { locations: true }))
    expect(parsed.definition).toStrictEqual(expected.definition)
    for (const schema of [compileSchema(source), compileSchemaAst(parsed.ast)]) {
      expect(schema.toESTree()).toStrictEqual(expected.toESTree())
      expect(compileSchemaAst(schema.toESTree()).definition).toStrictEqual(expected.definition)
    }
  })

  test('keeps optional fields, null, inclusive bounds and strict keys distinct', () => {
    const schema = compileSchema(`z.object({
      names: z.string().nonempty().array().nonempty(),
      score: z.int().gte(-1).nonpositive(),
      nickname: z.nullish(z.string()),
      alias: z.optional(z.string()),
    }).strict()`)
    const row = { names: ['Ada'], score: 0 }
    expect(schema.parse(row)).toEqual(row)
    const other = { ...row, score: -1, nickname: null }
    expect(schema.parse(other)).toEqual(other)
    for (const change of [
      { names: [] },
      { names: [''] },
      { score: -0.5 },
      { score: 1 },
      { score: -2 },
      { alias: null },
      { extra: true },
    ]) {
      expect(schema.safeParse({ ...row, ...change }).success).toBe(false)
    }
  })

  test('preserves .or() branch order and enforces the union limit', () => {
    const source =
      'z.object({a:z.string().default("x")}).or(z.object({b:z.boolean().default(true)}))'
    expect(compileSchema(source).parse({})).toEqual({ a: 'x' })
    expect(() => compileSchema(source, { maxUnionOptions: 1 })).toThrow(SchemaError)
  })

  test.each([
    'z.int(1)',
    'z.optional()',
    'z.nullable(z.string(), z.number())',
    'z.nullish(other)',
    'z.string().nullish(true)',
    'z.string().array(z.string())',
    'z.number().nonempty()',
    'z.string().nonempty(1)',
    'z.array(z.boolean()).nonempty().max(0)',
    'z.string().gte(1)',
    'z.array(z.boolean()).lte(1)',
    'z.number().gte()',
    'z.number().lte("1")',
    'z.string().nonnegative()',
    'z.boolean().nonpositive()',
    'z.number().nonpositive(0)',
    'z.number().positive().nonpositive()',
    'z.string().or()',
    'z.string().or(z.any())',
    'z.string().or(other())',
    'z.string().or(z.number(), z.boolean())',
    'z.string().strict()',
    'z.object({}).strict(false)',
  ])('rejects invalid alias syntax and constraints in %s', (source) => {
    expect(() => compileSchema(source)).toThrow(SchemaError)
    expect(() => compileSchemaAst(parseExpression(source))).toThrow(SchemaError)
  })
})
