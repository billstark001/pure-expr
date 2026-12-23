import { parseExpression } from 'pure-expr'
import { describe, expect, test, vi } from 'vitest'

import { compileSchema, compileSchemaAst, parseSchema, SchemaError } from '../src/index.js'

describe('external ESTree input', () => {
  test('accepts parser nodes with custom prototypes, location metadata and parent links', () => {
    class Identifier {
      type = 'Identifier'
      constructor(readonly name: string) {}
    }
    const ast = {
      type: 'CallExpression',
      callee: {
        type: 'MemberExpression',
        object: new Identifier('z'),
        property: new Identifier('literal'),
        computed: false,
      },
      arguments: [{ type: 'Literal', value: 'ok', raw: 'untrusted spelling' }],
      range: [0, 15],
    }
    Object.assign(ast.callee, { parent: ast })
    const schema = compileSchemaAst(ast)
    expect(schema.parse('ok')).toBe('ok')
    expect(schema.toESTree().arguments[0]).toStrictEqual({ type: 'Literal', value: 'ok' })
  })

  test('reads only own data fields, never invokes accessors or array methods', () => {
    const get = vi.fn(() => 'string')
    const ast = parseSchema('z.string()').ast
    Object.defineProperty(ast.callee.property, 'name', { get })
    expect(() => compileSchemaAst(ast)).toThrow(SchemaError)
    const literal = parseSchema('z.literal(1)').ast
    Object.defineProperty(literal.arguments, '0', { get })
    expect(() => compileSchemaAst(literal)).toThrow(SchemaError)
    const list = parseSchema('z.enum(["a"])').ast
    Object.assign(list.arguments, { map: get })
    expect(compileSchemaAst(list).parse('a')).toBe('a')
    expect(() => compileSchemaAst(Object.create(list))).toThrow(SchemaError)
    expect(get).not.toHaveBeenCalled()
  })

  test('rejects malformed and oversized structures before lowering', () => {
    const call = parseSchema('z.literal(1)').ast
    const literal = { type: 'Literal', value: 1 }
    const unary = { type: 'UnaryExpression', operator: '-', prefix: true, argument: literal }
    const cycle = { ...call }
    cycle.callee = { ...call.callee, object: cycle }
    for (const input of [
      null,
      'z.string()',
      {},
      [],
      cycle,
      { type: 'Program', body: [] },
      { ...call, arguments: {} },
      { ...call, arguments: Array(2) },
      { ...call, arguments: Array(3) },
      { ...call, optional: 0 },
      { ...call, callee: { ...call.callee, computed: true } },
      { ...call, callee: { ...call.callee, property: { type: 'Identifier', name: 'bad name' } } },
      { ...call, arguments: [{ ...literal, value: NaN }] },
      { ...call, arguments: [{ ...literal, value: null, regex: { pattern: 'x', flags: '' } }] },
      { ...call, arguments: [{ ...literal, bigint: '1' }] },
      { ...call, arguments: [{ ...unary, prefix: false }] },
      { ...call, arguments: [{ ...unary, operator: '+' }] },
    ]) {
      expect(() => compileSchemaAst(input)).toThrow(SchemaError)
    }
    const tuple = parseSchema('z.tuple([])').ast
    const elements = Object.assign([], { length: 2 ** 32 - 1 })
    expect(() =>
      compileSchemaAst({ ...tuple, arguments: [{ type: 'ArrayExpression', elements }] }),
    ).toThrow('AST node count')
  })

  test('accepts only static initializer properties', () => {
    const ast = parseSchema('z.object({ name: z.string() })').ast
    const shape = ast.arguments[0]
    if (shape.type !== 'ObjectExpression') throw new Error('Expected object literal')
    const key = shape.properties[0]
    for (const patch of [
      { kind: 'get' },
      { kind: 'set' },
      { method: true },
      { shorthand: true },
      { computed: true },
      { key: { type: 'Literal', value: '__proto__' } },
      { key: { type: 'Identifier', name: 42 } },
    ]) {
      const object = { ...shape, properties: [{ ...key, ...patch }] }
      expect(() => compileSchemaAst({ ...ast, arguments: [object] })).toThrow(SchemaError)
    }
  })

  test.each([
    'z.any()',
    'z.string().refine(() => true)',
    'z.object({a:z.number(), a:z.string()})',
    'z["string"]()',
    'z?.string()',
    'z.string().max(0).default("no")',
    'z.number().min(2).max(1)',
    'z.enum(["x","x"])',
    'z.object({ constructor: z.string() })',
  ])('applies the same expression and semantic checks to %s', (source) => {
    const ast = parseExpression(source)
    expect(() => parseSchema(source)).toThrow(SchemaError)
    expect(() => compileSchemaAst(ast)).toThrow(SchemaError)
  })

  test('counts AST nodes and depth independently of locations and metadata', () => {
    const source = 'z.string()'
    const ast = parseSchema(source).ast
    expect(compileSchemaAst(ast, { maxAstNodes: 4, maxAstDepth: 3 }).parse('ok')).toBe('ok')
    expect(() => compileSchemaAst(ast, { maxAstNodes: 3 })).toThrow('AST node count')
    expect(() => compileSchemaAst(ast, { maxAstDepth: 2 })).toThrow('AST depth')
    expect(() => parseSchema(source, { maxSourceLength: 9 })).toThrow('source length')
  })

  test('rechecks limits after parsing and while restoring edited trees', () => {
    const source = 'z.object({ a: z.union([z.string(), z.null()]), b: z.number() })'
    const ast = parseSchema(source).ast
    for (const limits of [
      { maxUnionOptions: 1 },
      { maxObjectProperties: 1 },
      { maxDefinitionLength: 20 },
    ]) {
      expect(() => parseSchema(source, limits)).toThrow(SchemaError)
      expect(() => compileSchemaAst(ast, limits)).toThrow(SchemaError)
    }
    expect(() => compileSchemaAst(ast, { maxAstDepth: Infinity })).toThrow(RangeError)
  })

  test('keeps compiled output independent of edits to source and emitted trees', () => {
    const original = parseSchema('z.object({ n: z.number() })').ast
    const compiled = compileSchemaAst(original)
    original.arguments.length = 0
    const emitted = compiled.toESTree()
    emitted.callee.property.name = 'other'
    const def = compiled.definition
    if (def.type !== 'object') throw new Error('Expected an object definition')
    expect(Object.isFrozen(def.properties.n)).toBe(true)
    expect(compiled.toESTree()).toEqual(
      compileSchema('z.strictObject({ n: z.number() })').toESTree(),
    )
    expect(compiled.parse({ n: 1 })).toEqual({ n: 1 })
  })

  test('canonicalizes disabled numeric constraints on a copy', () => {
    const definition = { type: 'number', integer: false, positive: false } as const
    const schema = compileSchema(definition)
    expect(compileSchemaAst(schema.toESTree()).definition).toStrictEqual(schema.definition)
    expect(definition.integer).toBe(false)
    expect(Object.isFrozen(definition)).toBe(false)
  })
})
