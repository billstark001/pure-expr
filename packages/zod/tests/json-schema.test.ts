import { Ajv } from 'ajv'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'

import { compileSchema } from '../src/index.js'

const draft2020 = new Ajv2020()

describe('JSON Schema export', () => {
  test.each(['input', 'output'] as const)('exports a valid empty tuple for %s', (io) => {
    const json = compileSchema('z.tuple([])').toJSONSchema({ io })
    expect(json).not.toHaveProperty('prefixItems')
    expect(draft2020.validateSchema(json)).toBe(true)
    const validate = draft2020.compile(json)
    expect(validate([])).toBe(true)
    expect(validate([null])).toBe(false)
    expect(validate({})).toBe(false)
  })

  test('preserves field names, nonempty tuples and nested descriptions', () => {
    const schema = compileSchema(`z.object({
      prefixItems: z.tuple([z.tuple([]).describe("empty")]),
      items: z.array(z.tuple([]).nullable()).optional()
    })`)
    const json = schema.toJSONSchema()
    expect(draft2020.validateSchema(json)).toBe(true)
    expect(json).toMatchObject({
      properties: {
        prefixItems: { prefixItems: [{ description: 'empty', maxItems: 0 }] },
      },
    })
    const validate = draft2020.compile(json)
    expect(validate({ prefixItems: [[]], items: [null, []] })).toBe(true)
    expect(validate({ prefixItems: [[1]] })).toBe(false)
    expect(validate({ prefixItems: [[]], items: [[1]] })).toBe(false)
  })

  test('runs the caller override after fixing the tuple at its original path', () => {
    const schema = compileSchema('z.object({ pair: z.tuple([]) })')
    const json = schema.toJSONSchema({
      override({ zodSchema, jsonSchema, path }) {
        if (zodSchema instanceof z.ZodTuple) {
          expect(jsonSchema).not.toHaveProperty('prefixItems')
          jsonSchema.title = path.join('.')
        }
      },
    })
    expect(json).toMatchObject({ properties: { pair: { title: 'properties.pair' } } })
    expect(schema.toJSONSchema()).not.toHaveProperty('properties.pair.title')
  })

  test.each(['draft-04', 'draft-07'])('omits the empty items array in %s', (target) => {
    const json = compileSchema('z.tuple([])').toJSONSchema({ target })
    expect(json).toMatchObject({ type: 'array', maxItems: 0 })
    expect(json).not.toHaveProperty('items')
    expect(json).not.toHaveProperty('additionalItems')
    if (target === 'draft-07') expect(new Ajv().validateSchema(json)).toBe(true)
  })

  test('keeps the required OpenAPI items schema without an empty anyOf', () => {
    const schema = compileSchema('z.tuple([])')
    const json = schema.toJSONSchema({ target: 'openapi-3.0' })
    expect(json).toEqual({ type: 'array', items: {}, maxItems: 0 })
    const metadata = z.registry<{ items: { title: string } }>()
    metadata.add(schema.toZod(), { items: { title: 'Item' } })
    expect(schema.toJSONSchema({ target: 'openapi-3.0', metadata }).items).toEqual({
      title: 'Item',
    })
  })
})
