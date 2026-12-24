import { parseExpression } from 'pure-expr'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'

import {
  compileSchema,
  compileSchemaAst,
  parseSchema,
  type SchemaDefinition,
  SchemaError,
} from '../src/index.js'

function schemaError(run: () => unknown): SchemaError {
  try {
    run()
  } catch (error) {
    if (error instanceof SchemaError) return error
    throw error
  }
  throw new Error('Expected a schema error')
}

describe('structured schema diagnostics', () => {
  test('keeps source coordinates and the underlying error on invalid syntax', () => {
    const result = schemaError(() => parseSchema('z.string()\r\n  )'))
    expect(result.code).toBe('invalid_syntax')
    expect(result.cause).toBeInstanceOf(Error)
    expect(result.loc?.start).toEqual({ line: 2, column: 2 })
    expect(result.path).toBeUndefined()
  })

  test('locates unsupported methods with zero-based columns', () => {
    const result = schemaError(() => compileSchema('z.string()\n  .transform(fn)'))
    expect(result.code).toBe('invalid_expression')
    expect(result.loc?.start).toEqual({ line: 2, column: 3 })
    expect(result.message).toContain('2:4')
  })

  test('locates a nested invalid projection in source and saved definitions', () => {
    const source = 'z.object({ user: z.object({\n  age: z.object({}).pick({missing:true})\n}) })'
    const path = ['properties', 'user', 'properties', 'age']
    const saved: SchemaDefinition = {
      type: 'object',
      properties: {
        user: {
          type: 'object',
          properties: {
            age: {
              type: 'pick',
              inner: { type: 'object', properties: {} },
              mask: { missing: true },
            },
          },
        },
      },
    }
    for (const run of [() => compileSchema(source), () => parseSchema(source)]) {
      const result = schemaError(run)
      expect(result).toMatchObject({ code: 'invalid_definition', path })
      expect(result.loc?.start).toEqual({ line: 2, column: 7 })
      expect(result.cause).toBeInstanceOf(Error)
    }
    const ast = parseExpression(source, { locations: true })
    for (const run of [() => compileSchema(saved), () => compileSchemaAst(ast)]) {
      const result = schemaError(run)
      expect(result).toMatchObject({ code: 'invalid_definition', path })
      expect(result.loc).toBeUndefined()
    }
  })

  test.each([
    ['z.array(z.string().int())', 'invalid_definition', ['element']],
    ['z.record(z.string(),z.string().positive())', 'invalid_definition', ['value']],
    ['z.tuple([z.string(),z.int().length(3)])', 'invalid_definition', ['items', 1]],
    ['z.string().or(z.union([]))', 'invalid_definition', ['options', 1, 'options']],
    ['z.object({ toString: z.string() })', 'reserved_field', ['properties', 'toString']],
    [
      'z.array(z.discriminatedUnion("k", [z.object({ k: z.literal(1) }), z.object({ k: z.literal(1) })]))',
      'invalid_discriminator',
      ['element'],
    ],
  ] as const)('reports normalized paths in %s', (source, code, path) => {
    const result = schemaError(() => parseSchema(source))
    expect(result).toMatchObject({ code, path })
    expect(result.loc?.start.column).toBeGreaterThan(0)
  })

  test('distinguishes malformed trees, definition grammar and compiler limits', () => {
    expect(schemaError(() => compileSchemaAst({})).code).toBe('invalid_ast')
    const saved = { type: 'array', element: { type: 'string', minLength: -1 } } as const
    const invalid = schemaError(() => compileSchema(saved))
    expect(invalid).toMatchObject({ code: 'invalid_definition', path: ['element', 'minLength'] })
    expect(invalid.cause).toBeInstanceOf(z.ZodError)
    const limited = schemaError(() =>
      compileSchema('z.array(z.string().or(z.int()))', { maxUnionOptions: 1 }),
    )
    expect(limited).toMatchObject({ code: 'limit_exceeded', path: ['element'] })
  })

  test('uses the same limit code across source, AST and saved definition checks', () => {
    const source = 'z.object({ role: z.literal("viewer").or(z.int()) })'
    const { ast, definition } = parseSchema(source)
    const check = (run: () => unknown) => expect(schemaError(run).code).toBe('limit_exceeded')
    check(() => parseSchema(source, { maxSourceLength: 5 }))
    for (const limits of [{ maxAstNodes: 3 }, { maxAstDepth: 2 }]) {
      check(() => compileSchema(source, limits))
      check(() => compileSchemaAst(ast, limits))
    }
    for (const limits of [
      { maxDefinitionNodes: 3 },
      { maxDefinitionDepth: 2 },
      { maxDefinitionLength: 1 },
      { maxDefinitionLength: 20 },
      { maxObjectProperties: 0 },
      { maxUnionOptions: 1 },
    ]) {
      check(() => parseSchema(source, limits))
      check(() => compileSchemaAst(ast, limits))
      check(() => compileSchema(definition, limits))
    }
  })
})
