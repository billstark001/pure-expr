import { parseExpression } from 'pure-expr'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'

import { compileSchema, compileSchemaAst, parseSchema } from '../src/index.js'

const profile = `z.strictObject({
  name: z.string().min(1).describe("Display name"),
  enabled: z.boolean().default(true),
  alias: z.string().nullable().optional()
}).describe("Profile")`

describe('schema expressions', () => {
  test('reuses the original checked snapshot until an edited AST is explicitly compiled', () => {
    const parsed = parseSchema('z.int()', { maxInputDepth: 1 })
    const { compiled } = parsed
    expect(parsed.definition).toBe(compiled.definition)
    expect(Object.isFrozen(parsed.definition)).toBe(true)
    expect(compiled.validate(3)).toBe(true)
    expect(compiled.validate(1.5)).toBe(false)
    parsed.ast.callee.property.name = 'string'
    expect(compileSchemaAst(parsed.ast).validate('text')).toBe(true)
    expect(compiled.validate('text')).toBe(false)
    expect(compiled.parse(3)).toBe(3)
    expect(compileSchema(parsed.definition).toESTree()).toStrictEqual(compiled.toESTree())
  })

  test('preserves the original syntax and locations while exporting a canonical AST', () => {
    const source = '\n  z.object({ name: z.string().min(2).min(1) })'
    const parsed = parseSchema(source)
    expect(parsed.source).toBe(source)
    expect(parsed.ast).toStrictEqual(parseExpression(source, { locations: true }))
    expect(parsed.definition).toEqual({
      type: 'object',
      properties: {
        name: {
          type: 'string',
          checks: [
            { op: 'min', value: 2 },
            { op: 'min', value: 1 },
          ],
        },
      },
    })

    const ast = compileSchemaAst(parsed.ast).toESTree()
    expect(ast).toMatchObject({
      type: 'CallExpression',
      callee: { property: { type: 'Identifier', name: 'object' } },
    })
    expect(ast).not.toHaveProperty('loc')
    expect(ast).toStrictEqual(
      compileSchema('z.object({ name: z.string().min(2).min(1) })').toESTree(),
    )
    expect(parsed.ast).toMatchObject({ callee: { property: { name: 'object' } } })
  })

  test('builds fresh trees from decoded values without copying raw token spellings', () => {
    const ast = parseExpression(String.raw`z.literal("\u0041")`)
    const schema = compileSchemaAst(ast)
    const emitted = schema.toESTree()
    expect(emitted.arguments[0]).toEqual({ type: 'Literal', value: 'A' })
    expect(schema.toESTree().arguments[0]).not.toBe(emitted.arguments[0])
    expect(schema.toZod()).toBe(schema.toZod())
  })

  test.each([-1.5, -0])('emits %s as a unary minus over a non-negative literal', (value) => {
    const schema = compileSchema({ type: 'literal', value })
    const ast = schema.toESTree()
    expect(ast.arguments[0]).toMatchObject({
      type: 'UnaryExpression',
      operator: '-',
      prefix: true,
      argument: { type: 'Literal', value: Math.abs(value) },
    })
    expect(compileSchemaAst(ast).definition).toStrictEqual(schema.definition)
  })

  test.each([
    {
      name: 'descriptions, defaults and strict objects',
      source: profile,
      valid: { name: 'Ada', alias: null },
      invalid: { name: 'Ada', extra: true },
    },
    {
      name: 'quoted keys, escapes and length constraints',
      source: String.raw`z.object({ 'display-name': z.literal('A\'B'), '数\n量': z.array(z.string().length(2)).min(1).max(3) })`,
      valid: { 'display-name': "A'B", '数\n量': ['ab'] },
      invalid: { 'display-name': "A'B", '数\n量': ['a'] },
    },
    {
      name: 'records, tuples, unions and numeric constraints',
      source: `z.record(z.string(), z.tuple([
        z.union([z.literal(-1), z.null()]),
        z.array(z.number().int().positive().max(3)).length(2)
      ]))`,
      valid: { a: [-1, [1, 2]], b: [null, [2, 3]] },
      invalid: { a: [-1, [0, 1.5]] },
    },
    {
      name: 'discriminated unions with literal and enum tags',
      source: `z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('count'), n: z.number().min(-2.5).max(10).default(-1) }),
        z.strictObject({ kind: z.enum(['a', 'b']), label: z.string().min(1).max(4) })
      ])`,
      valid: { kind: 'count' },
      invalid: { kind: 'b', label: 'length' },
    },
  ])('round-trips $name', ({ source, valid, invalid }) => {
    const original = compileSchema(source)
    const parsed = parseSchema(source)
    const fromAst = compileSchemaAst(parsed.ast)
    const restored = compileSchema(JSON.parse(JSON.stringify(parsed.definition)))
    const canonical = restored.toESTree()
    const fromCanonical = compileSchemaAst(JSON.parse(JSON.stringify(canonical)))

    expect(parsed.definition).toEqual(original.definition)
    const expected = original.parse(valid)
    const issues = original.safeParse(invalid).error?.issues
    expect(issues).toBeDefined()
    for (const schema of [parsed.compiled, fromAst, restored, fromCanonical]) {
      expect(schema.definition).toStrictEqual(original.definition)
      expect(schema.toESTree()).toStrictEqual(canonical)
      expect(schema.parse(valid)).toEqual(expected)
      expect(schema.validate(valid)).toBe(true)
      expect(schema.validate(invalid)).toBe(false)
      expect(schema.safeParse(invalid).error?.issues).toEqual(issues)
      for (const io of ['input', 'output'] as const) {
        expect(schema.toJSONSchema({ io })).toEqual(z.toJSONSchema(original.toZod(), { io }))
      }
    }
  })
})

test('JSON Schema describes missing defaults on input and populated fields on output', () => {
  const schema = compileSchema(profile)
  expect(schema.toJSONSchema({ io: 'input' })).toMatchObject({
    description: 'Profile',
    additionalProperties: false,
    required: ['name'],
    properties: {
      name: { type: 'string', minLength: 1, description: 'Display name' },
      enabled: { type: 'boolean', default: true },
    },
  })
  expect(schema.toJSONSchema()).toEqual(schema.toJSONSchema({ io: 'output' }))
  expect(schema.toJSONSchema()).toMatchObject({ required: ['name', 'enabled'] })
  expect(schema.parse({ name: 'Ada' })).toEqual({ name: 'Ada', enabled: true })
})
