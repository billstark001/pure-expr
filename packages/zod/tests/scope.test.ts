import { parseExpression } from 'pure-expr'
import { describe, expect, test, vi } from 'vitest'

import {
  compileSchema,
  compileSchemaAst,
  defaultSchemaLimits,
  parseSchema,
  SchemaError,
  type SchemaScope,
} from '../src/index.js'
import { createScope } from '../src/scope.js'

describe('static schema scope', () => {
  test('inlines schema references and constants into self-contained definitions and ESTree', () => {
    const options = {
      scope: {
        schemas: {
          Row: 'z.object({ point: Point, language: z.enum(LANGUAGES), kind: z.literal(KIND) })',
          Point: 'z.object({ x: Coord, y: Coord }).describe(LABEL)',
          Coord: compileSchema('z.number().min(0).max(100)').definition,
        },
        values: { LANGUAGES: ['en', 'zh'], KIND: 'preview', LABEL: 'Position' },
      },
    }
    const parsed = parseSchema('Row', options)
    expect(parsed.ast).toMatchObject({ type: 'Identifier', name: 'Row' })
    const canonical = parsed.compiled.toESTree()
    const row = { point: { x: 10, y: 0 }, language: 'zh', kind: 'preview' }
    for (const schema of [
      parsed.compiled,
      compileSchema('Row', options),
      compileSchemaAst(parsed.ast, options),
      compileSchema(JSON.parse(JSON.stringify(parsed.definition))),
      compileSchemaAst(JSON.parse(JSON.stringify(canonical))),
    ]) {
      expect(schema.definition).toStrictEqual(parsed.definition)
      expect(schema.toESTree()).toStrictEqual(canonical)
      expect(schema.parse(row)).toEqual(row)
      expect(schema.validate({ ...row, point: { x: -1, y: 0 } })).toBe(false)
      expect(schema.toJSONSchema()).toMatchObject({
        properties: { point: { description: 'Position' } },
      })
    }
    expect(() => compileSchemaAst(parsed.ast)).toThrow(SchemaError)
  })

  test('keeps chained constraints local to each use of a saved definition', () => {
    const N = { type: 'number' } as const
    const options = { scope: { schemas: { N }, values: { MIN: 2 } } }
    const parsed = compileSchema('z.tuple([N.min(MIN), N.int(), N])', options)
    expect(parsed.validate([2.5, 0, 0.5])).toBe(true)
    expect(parsed.validate([1, 0, 0.5])).toBe(false)
    expect(parsed.validate([2, 0.5, 0.5])).toBe(false)
    expect(N).toEqual({ type: 'number' })
    expect(Object.isFrozen(N)).toBe(false)
  })

  test('copies scoped JSON into the snapshot without freezing or retaining caller data', () => {
    const options = { scope: { values: { NAMES: ['Ada'], ITEMS: [{ name: 'Ada' }] } } }
    const schema = compileSchema(
      'z.object({ items: z.array(z.object({ name: z.enum(NAMES) })).default(ITEMS) })',
      options,
    )
    options.scope.values.NAMES[0] = 'Lin'
    options.scope.values.ITEMS[0].name = 'Lin'
    expect(schema.parse({})).toEqual({ items: [{ name: 'Ada' }] })
    expect(schema.validate({ items: [{ name: 'Lin' }] })).toBe(false)
  })

  test('captures constants in named callbacks while the parameter shadows a binding', () => {
    const scope = {
      schemas: {
        Score: 'z.number().refine(x => x <= RULE.max, { error: issue => RULE.message })',
      },
      values: { x: 0, RULE: { max: 5, message: 'Too high' } },
    }
    const compiled = compileSchema('Score', { scope })
    scope.values.RULE.max = 10
    scope.values.RULE.message = 'Changed'
    for (const schema of [
      compiled,
      compileSchema(compiled.definition),
      compileSchemaAst(compiled.toESTree()),
    ]) {
      expect(schema.validate(5)).toBe(true)
      expect(schema.safeParse(6).error?.issues[0].message).toBe('Too high')
    }
    expect(compileSchema('Score', { scope }).validate(6)).toBe(true)
  })

  test('resolves used bindings once per compilation and leaves unused sources unparsed', () => {
    const lower = vi.fn(() => ({ type: 'string' }) as const)
    const scope = createScope(
      { schemas: { Used: 'z.string()', Unused: 'invalid syntax (' } },
      defaultSchemaLimits,
      lower,
    )
    expect(scope.schema('Used')).toEqual({ type: 'string' })
    expect(scope.schema('Used')).toEqual({ type: 'string' })
    expect(lower).toHaveBeenCalledExactlyOnceWith('z.string()')
    expect(
      compileSchema('Used', { scope: { schemas: { Used: 'z.int()', Other: 'Other' } } }).validate(
        3,
      ),
    ).toBe(true)
  })

  test('rejects unknown names, incorrect binding kinds and cycles', () => {
    const scope = {
      schemas: { A: 'z.array(B)', B: 'A.optional()', Self: 'Self', T: 'z.int()' },
      values: { N: 1 },
    }
    for (const source of ['Missing', 'A', 'Self', 'N', 'z.literal(T)', 'z.number().min(Missing)']) {
      for (const run of [
        () => compileSchema(source, { scope }),
        () => compileSchemaAst(parseExpression(source), { scope }),
      ])
        expect(run).toThrow(SchemaError)
    }
    expect(() => compileSchema('A', { scope })).toThrow('Circular')
  })

  test('rejects invalid names, malformed maps and non-JSON inputs before reading properties', () => {
    const read = vi.fn(() => 123)
    const getter = Object.defineProperty({}, 'N', { get: read, enumerable: true })
    const getterScope = Object.defineProperty({}, 'values', { get: read, enumerable: true })
    const circular: Record<string, unknown> = {}
    circular.self = circular
    for (const scope of [
      null,
      [],
      { other: {} },
      { values: [] },
      { schemas: { A: 42 } },
      { schemas: { A: 'z.string()' }, values: { A: 1 } },
      { values: getter },
      getterScope,
      { schemas: getter },
      { values: { N: [getter] } },
      { values: circular },
      { values: { N: () => 1 } },
      { values: { N: new Date() } },
      { schemas: Object.create({ A: 'z.string()' }) },
      ...['z', 'constructor', '__proto__', 'prototype', 'class', 'undefined', 'a.b', 'a b', ''].map(
        (name) => ({ values: { [name]: 1 } }),
      ),
    ]) {
      expect(() => compileSchema('z.int()', { scope: scope as SchemaScope })).toThrow(SchemaError)
    }
    expect(read).not.toHaveBeenCalled()
  })

  test('charges named sources, the cache, reference chains and expanded uses independently', () => {
    const scope = { schemas: { A: 'B', B: 'C', C: 'z.int()' } }
    expect(() => compileSchema('A', { scope, maxSourceLength: 8 })).toThrow('source length')
    expect(() => compileSchema('A', { scope, maxDefinitionDepth: 2 })).toThrow('reference depth')
    expect(() => compileSchema('A', { scope, maxDefinitionNodes: 6 })).toThrow('node budget')
    expect(() => compileSchema('A', { scope, maxDefinitionLength: 20 })).toThrow(
      'definition length budget',
    )
    expect(
      compileSchema('A', { scope, maxSourceLength: 9, maxDefinitionDepth: 3 }).validate(2),
    ).toBe(true)
    const options = {
      scope: { schemas: { T: { type: 'string' } } },
      maxDefinitionNodes: 2,
    } as const
    expect(compileSchema('T', { ...options, maxDefinitionDepth: 2 }).validate('ok')).toBe(true)
    expect(() => compileSchema('z.tuple([T,T])', options)).toThrow('node budget')
    expect(() => compileSchema('z.tuple([T])', options)).toThrow('node count')
    expect(() => compileSchema('z.object({a:T,b:T}).pick({})', options)).toThrow('node budget')
    expect(() =>
      compileSchema('z.tuple([z.enum(N),z.enum(N)])', {
        scope: { values: { N: ['A', 'B'] } },
        maxDefinitionNodes: 4,
      }),
    ).toThrow('node budget')
  })

  test('charges aliases even when their dependencies were resolved earlier', () => {
    const scope: ReturnType<typeof createScope> = createScope(
      { schemas: { A: 'B', B: 'C', C: { type: 'string' } } },
      { ...defaultSchemaLimits, maxDefinitionDepth: 2 },
      (name) => scope.schema(name),
    )
    expect(scope.schema('B')).toEqual({ type: 'string' })
    expect(() => scope.schema('A')).toThrow('reference depth')
  })
})
