import { describe, expect, test } from 'vitest'
import { z } from 'zod'

import {
  compileSchema,
  compileSchemaAst,
  defaultSchemaLimits,
  parseSchema,
  type SchemaDefinition,
  SchemaError,
  type SchemaLimits,
} from '../src/index.js'

describe('schema budgets', () => {
  test('applies source and AST budgets during parsing', () => {
    const source = 'z.string()'
    expect(compileSchema(source, { maxSourceLength: source.length }).parse('')).toBe('')
    expect(() => compileSchema(source, { maxSourceLength: source.length - 1 })).toThrow(
      'source length',
    )
    expect(() => compileSchema(source, { maxAstNodes: 3 })).toThrow('AST node count')
    expect(() => compileSchema(source, { maxAstDepth: 2 })).toThrow('AST depth')
    expect(() => compileSchema(' '.repeat(defaultSchemaLimits.maxSourceLength) + source)).toThrow(
      SchemaError,
    )
  })

  test.each([
    ['z.object({a: z.string(), b: z.number()})', { maxObjectProperties: 1 }],
    ['z.union([z.string(), z.number()])', { maxUnionOptions: 1 }],
    [
      'z.discriminatedUnion("k", [z.object({ k:z.literal(1) }), z.object({ k:z.literal(2) })])',
      { maxUnionOptions: 1 },
    ],
    ['z.array(z.array(z.string()))', { maxDefinitionDepth: 3 }],
    ['z.tuple([z.string(), z.number()])', { maxDefinitionNodes: 4 }],
    ['z.literal("a long literal")', { maxDefinitionLength: 16 }],
  ] as const)('enforces limits on both source and saved definitions for %s', (source, limits) => {
    const { ast, definition } = parseSchema(source)
    expect(() => compileSchema(source, limits)).toThrow(SchemaError)
    expect(() => compileSchemaAst(ast, limits)).toThrow(SchemaError)
    expect(() => compileSchema(definition, limits)).toThrow(SchemaError)
  })

  test('counts AST nodes and definition values independently at the exact bounds', () => {
    const source = 'z.string()'
    const limits = { maxAstNodes: 4, maxAstDepth: 3, maxDefinitionNodes: 2, maxDefinitionDepth: 2 }
    const { ast, definition, compiled } = parseSchema(source, limits)
    expect(compileSchemaAst(compiled.toESTree(), limits).definition).toEqual(definition)
    for (const override of [{ maxAstNodes: 3 }, { maxAstDepth: 2 }]) {
      const tight = { ...limits, ...override }
      expect(compileSchema(definition, tight).validate('ok')).toBe(true)
      expect(() => compileSchema(source, tight)).toThrow(SchemaError)
      expect(() => compileSchemaAst(ast, tight)).toThrow(SchemaError)
    }
    for (const override of [{ maxDefinitionNodes: 1 }, { maxDefinitionDepth: 1 }]) {
      const tight = { ...limits, ...override }
      expect(() => compileSchema(definition, tight)).toThrow(SchemaError)
      expect(() => parseSchema(source, tight)).toThrow(SchemaError)
      expect(() => compileSchemaAst(ast, tight)).toThrow(SchemaError)
    }
  })

  test('can raise the ESTree depth alone to restore a deep JSON definition', () => {
    let definition: SchemaDefinition = { type: 'string' }
    for (let i = 0; i < 21; i++) definition = { type: 'object', properties: { child: definition } }
    const limits = { maxDefinitionDepth: 44, maxAstDepth: 66 }
    const tree = compileSchema(definition, limits).toESTree()
    expect(() => compileSchemaAst(tree)).toThrow('AST depth')
    expect(compileSchemaAst(tree, limits).definition).toStrictEqual(definition)
    expect(() => compileSchemaAst(tree, { ...limits, maxDefinitionDepth: 43 })).toThrow('depth')
  })

  test('rejects unrecognized options on every entry point, including JavaScript typos', () => {
    const { ast, definition } = parseSchema('z.int()')
    for (const options of [{ maxInputNode: 1 }, { toString: 2 }, { [Symbol('extra')]: 0 }]) {
      const limits = options as Partial<SchemaLimits>
      expect(() => parseSchema('z.int()', limits)).toThrow(RangeError)
      expect(() => compileSchema('z.int()', limits)).toThrow('Unknown schema limit')
      expect(() => compileSchema(definition, limits)).toThrow(RangeError)
      expect(() => compileSchemaAst(ast, limits)).toThrow(RangeError)
    }
  })

  test('rejects invalid limits', () => {
    for (const maxInputNodes of [-1, 1.5, NaN, Infinity, undefined]) {
      expect(() => compileSchema('z.boolean()', { maxInputNodes })).toThrow(RangeError)
    }
    expect(() => compileSchema('z.boolean()', { maxAstDepth: 129 })).toThrow(RangeError)
    expect(() => compileSchema('z.boolean()', { maxDefinitionDepth: 129 })).toThrow(RangeError)
  })
})

describe('validation budgets', () => {
  test('rechecks the size of the document when applying defaults', () => {
    const schema = compileSchema('z.object({ name: z.string().default("guest") })', {
      maxInputLength: 8,
    })
    expect(schema.safeParse({}).error?.issues[0].message).toContain('After applying defaults')
    expect(schema.validate({})).toBe(false)
    expect(schema.validate({ name: 'Ada' })).toBe(true)
    expect(schema.parse({ name: 'Ada' })).toEqual({ name: 'Ada' })
  })

  test('uses the same preflight for parse and safeParse on each call', () => {
    const schema = compileSchema('z.array(z.string())', { maxInputNodes: 2, maxInputLength: 3 })
    for (const data of [['a', 'b'], ['long'], [undefined]]) {
      expect(schema.validate(data)).toBe(false)
      const result = schema.safeParse(data)
      expect(result.success).toBe(false)
      expect(result.error?.issues[0]).toMatchObject({ code: 'custom', path: [] })
      expect(() => schema.parse(data)).toThrow(z.ZodError)
    }
    expect(schema.parse(['abc'])).toEqual(['abc'])
    expect(schema.toZod().parse(['long'])).toEqual(['long'])
  })

  test('rejects accessors and excessively deep input before validation', () => {
    const schema = compileSchema('z.object({ a: z.array(z.number()) })', { maxInputDepth: 2 })
    const row = Object.defineProperty({}, 'a', {
      enumerable: true,
      get() {
        throw new Error('getter ran')
      },
    })
    expect(schema.safeParse(row).error?.issues[0].message).toContain('data properties')
    expect(schema.validate(row)).toBe(false)
    expect(schema.validate({ a: [1] })).toBe(false)
    expect(schema.safeParse({ a: [1] }).error?.issues[0].message).toContain('depth')
    expect(schema.parse({ a: [] })).toEqual({ a: [] })
  })
})
