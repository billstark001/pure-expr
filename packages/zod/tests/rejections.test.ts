import { describe, expect, test, vi } from 'vitest'

import { compileSchema, type SchemaDefinition, SchemaError } from '../src/index.js'

describe('restricted schema expressions', () => {
  test('rejects embedded calls and trailing code without executing them', () => {
    const getValue = vi.fn(() => 'name')
    vi.stubGlobal('getValue', getValue)
    try {
      for (const source of [
        'getValue(), z.string()',
        'z.literal(getValue())',
        'z.object({ [getValue()]: z.number() })',
        'z.string(); getValue()',
      ]) {
        expect(() => compileSchema(source)).toThrow(SchemaError)
      }
      expect(getValue).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test.each([
    'z.string(',
    'z.string',
    'other.string()',
    'z["string"]()',
    'z.string()["min"](1)',
    'z?.string()',
    'z.string?.()',
    'z.string().constructor()',
    'z.string().parse("ok")',
    'z.any()',
    'z.coerce.number()',
    'z.lazy(() => z.string())',
    'z.string().refine((x, y) => true)',
    'z.number().transform(fn)',
    'z.number().default(x => x)',
    'z.string().regex(/x/)',
    'z.object({ ...shape })',
    'z.object({ name })',
    'z.object({ ["name"]: z.string() })',
    'z.object({ name: z.string(), "name": z.number() })',
    String.raw`z.object({ a: z.string(), "\u0061": z.number() })`,
    'z.enum(["yes", ...more])',
    'z.tuple([z.string(), , z.boolean()])',
    'z.string(...[])',
  ])('rejects unsupported syntax or calls in %s', (source) => {
    expect(() => compileSchema(source)).toThrow(SchemaError)
  })

  test.each([
    'z.number(1)',
    'z.array()',
    'z.record(z.boolean(), z.string())',
    'z.record(z.literal(true), z.string())',
    'z.literal([])',
    'z.enum([1])',
    'z.object([])',
    'z.union(z.string())',
    'z.literal({})',
    'z.literal(42n)',
    'z.literal(1e999)',
    'z.literal(undefined)',
    'z.string().min(1 / 0)',
    'z.string().min(-1)',
    'z.array(z.number()).length(0.5)',
    'z.number().max("42")',
    'z.boolean().min(1)',
    'z.string().int()',
    'z.number().optional(1)',
    'z.string().describe(false)',
  ])('rejects invalid arguments or receivers in %s', (source) => {
    expect(() => compileSchema(source)).toThrow(SchemaError)
  })
})

function expectInvalidDefinition(input: unknown) {
  expect(() => compileSchema(input as SchemaDefinition)).toThrow(SchemaError)
}

describe('untrusted schema definitions', () => {
  test.each(['__proto__', 'constructor', 'prototype'])('rejects %s on both paths', (key) => {
    const source = `z.strictObject({ "${key}": z.string() })`
    const definition = { type: 'object', properties: { [key]: { type: 'string' } } }
    expect(() => compileSchema(source)).toThrow(SchemaError)
    expectInvalidDefinition(definition)
  })

  test('checks nested definitions and rejects unknown fields instead of ignoring them', () => {
    for (const element of [
      { type: 'custom' },
      { type: 'number', transform: 'fn' },
      { type: 'array' },
      { type: 'string', minLength: -1 },
      { type: 'enum', values: ['yes', null] },
      { type: 'literal', value: Number.NaN },
      { type: 'literal', value: undefined },
      { type: 'default', inner: { type: 'string' }, value: () => 'ok' },
    ]) {
      expectInvalidDefinition({ type: 'array', element })
    }
  })

  test('rejects circular definitions and nested accessors before Zod reads them', () => {
    const properties: Record<string, unknown> = {}
    const circular = { type: 'object', properties }
    properties.self = circular
    expectInvalidDefinition(circular)

    const get = vi.fn(() => 'string')
    const element = Object.defineProperty({}, 'type', { get, enumerable: true })
    expectInvalidDefinition({ type: 'array', element })
    expect(get).not.toHaveBeenCalled()
  })
})
