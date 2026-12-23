import { z } from 'zod'

import { exactLength, type SchemaDefinition, SchemaError, type SchemaLimits } from './definition.js'
import { isUnsafeKey } from './input.js'

type Path = (string | number)[]

function checkBounds(path: Path, min?: number, max?: number) {
  if (min !== undefined && max !== undefined && min > max) {
    throw new SchemaError('Minimum cannot exceed maximum', { code: 'invalid_bounds', path })
  }
}

function checkDiscriminator(path: Path, key: string, options: readonly SchemaDefinition[]) {
  const code = 'invalid_discriminator'
  if (isUnsafeKey(key))
    throw new SchemaError(`Unsafe discriminator '${key}'`, {
      code,
      path: [...path, 'discriminator'],
    })
  const seen = new Set<unknown>()
  for (const [index, option] of options.entries()) {
    const tag =
      option.type === 'object' && Object.hasOwn(option.properties, key)
        ? option.properties[key]
        : undefined
    if (tag?.type !== 'literal' && tag?.type !== 'enum') {
      throw new SchemaError(`Each branch must declare a literal or enum discriminator '${key}'`, {
        code,
        path: [...path, 'options', index, 'properties', key],
      })
    }
    for (const value of tag.type === 'literal' ? [tag.value] : tag.values) {
      if (seen.has(value))
        throw new SchemaError(`Duplicate discriminator value '${value}'`, {
          code,
          path: [...path, 'options', index, 'properties', key],
        })
      seen.add(value)
    }
  }
}

export function buildSchema(definition: SchemaDefinition, limits: SchemaLimits) {
  let hasDefaults = false
  // A single stack keeps successful compilation from copying a path for each field.
  const path: Path = []

  function build(node: SchemaDefinition, property?: string, index?: string | number): z.ZodType {
    const depth = path.length
    if (property !== undefined) path.push(property)
    if (index !== undefined) path.push(index)
    const schema = buildNode(node)
    path.length = depth
    return node.description === undefined ? schema : schema.describe(node.description)
  }

  function buildNode(node: SchemaDefinition): z.ZodType {
    switch (node.type) {
      case 'string':
      case 'array': {
        checkBounds(path, node.minLength, node.maxLength)
        let schema = node.type === 'string' ? z.string() : z.array(build(node.element, 'element'))
        const length = exactLength(node)
        if (length !== undefined) return schema.length(length)
        if (node.minLength !== undefined) schema = schema.min(node.minLength)
        if (node.maxLength !== undefined) schema = schema.max(node.maxLength)
        return schema
      }
      case 'number': {
        checkBounds(path, node.min, node.max)
        if (node.integer) {
          const lower = node.positive ? 1 : Number.MIN_SAFE_INTEGER
          const upper = Number.MAX_SAFE_INTEGER
          const min = Math.max(lower, Math.ceil(node.min ?? lower))
          const max = Math.min(upper, Math.floor(node.max ?? upper))
          if (min > max)
            throw new SchemaError('No safe integer satisfies the bounds', {
              code: 'invalid_bounds',
              path,
            })
        }
        let schema = node.integer ? z.int() : z.number()
        if (node.min !== undefined) schema = schema.min(node.min)
        if (node.max !== undefined) schema = schema.max(node.max)
        if (node.positive) {
          if (node.max !== undefined && node.max <= 0)
            throw new SchemaError('Expected a positive maximum', { code: 'invalid_bounds', path })
          schema = schema.positive()
        }
        return schema
      }
      case 'boolean':
        return z.boolean()
      case 'null':
        return z.null()
      case 'literal':
        return z.literal(node.value)
      case 'enum':
        if (new Set(node.values).size !== node.values.length)
          throw new SchemaError('Duplicate enum value', { code: 'duplicate_enum_value', path })
        return z.enum(node.values)
      case 'object': {
        const fields = Object.entries(node.properties)
        if (fields.length > limits.maxObjectProperties) {
          throw new SchemaError(
            `Object exceeds maximum property count (${limits.maxObjectProperties})`,
            { code: 'limit_exceeded', path },
          )
        }
        // A missing field must never resolve to a method inherited from Object.prototype.
        for (const [name] of fields) {
          if (Object.hasOwn(Object.prototype, name)) {
            throw new SchemaError(`Reserved object field '${name}'`, {
              code: 'reserved_field',
              path: [...path, 'properties', name],
            })
          }
        }
        return z.strictObject(
          Object.fromEntries(
            fields.map(([name, field]) => [name, build(field, 'properties', name)]),
          ),
        )
      }
      case 'record':
        return z.record(z.string(), build(node.value, 'value'))
      case 'tuple': {
        const items = node.items.map((item, index) => build(item, 'items', index))
        return items.length ? z.tuple([items[0], ...items.slice(1)]) : z.tuple([])
      }
      case 'union':
      case 'discriminatedUnion': {
        if (node.options.length > limits.maxUnionOptions) {
          throw new SchemaError(`Union exceeds maximum option count (${limits.maxUnionOptions})`, {
            code: 'limit_exceeded',
            path,
          })
        }
        if (node.type === 'union')
          return z.union(node.options.map((option, index) => build(option, 'options', index)))
        // Reject ambiguous tags now. Zod may build the lookup table on the first parse.
        checkDiscriminator(path, node.discriminator, node.options)
        const objects = node.options.map((branch, index) => {
          const schema = build(branch, 'options', index)
          if (!(schema instanceof z.ZodObject))
            throw new SchemaError('Expected an object branch', {
              code: 'invalid_discriminator',
              path: [...path, 'options', index],
            })
          return schema
        })
        return z.discriminatedUnion(node.discriminator, [objects[0], ...objects.slice(1)])
      }
      case 'optional':
        return build(node.inner, 'inner').optional()
      case 'nullable':
        return build(node.inner, 'inner').nullable()
      case 'default': {
        hasDefaults = true
        const schema = build(node.inner, 'inner')
        // Zod short-circuits missing values, so validate the fallback at compile time.
        const result = schema.safeParse(node.value, { jitless: true })
        if (!result.success) {
          throw new SchemaError('Default value does not satisfy the schema', {
            code: 'invalid_default',
            path,
            cause: result.error,
          })
        }
        return schema.default(node.value)
      }
    }
  }

  const schema = build(definition)
  return { schema, hasDefaults }
}
