import { z } from 'zod'

import { compileCallback } from './callback.js'
import {
  checkDefinitionInput,
  type JSONValue,
  type Scalar,
  type SchemaCheck,
  type SchemaDefinition,
  SchemaError,
  type SchemaLimits,
  type SchemaMessage,
} from './definition.js'
import { isUnsafeKey, type JSONSize } from './input.js'

type Path = (string | number)[]

// Zod shallow-copies literal defaults. Compound values need a fresh tree on every use.
function copyJSON(value: JSONValue): JSONValue {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(copyJSON)
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, copyJSON(child)]))
}

export function buildSchema(definition: SchemaDefinition, limits: SchemaLimits) {
  let needsOutputCheck = false
  // Limit aggregate copying even for defaults reached through failed union branches.
  // Direct calls on toZod() use native validation without document budgets.
  let remaining: JSONSize | undefined
  function materialize(value: JSONValue, size: JSONSize) {
    if (remaining) {
      remaining.nodes -= size.nodes
      remaining.length -= size.length
      if (remaining.nodes < 0 || remaining.length < 0)
        throw new SchemaError('Compound defaults exceed the copy budget', {
          code: 'limit_exceeded',
          path,
        })
    }
    return copyJSON(value)
  }
  // A single stack keeps successful compilation from copying a path for each field.
  const path: Path = []

  function params(error?: SchemaMessage) {
    if (error === undefined) return undefined
    if (typeof error !== 'string') return { error: compileCallback(error, 'error', limits) }
    if (error.length > limits.maxMessageLength)
      throw new SchemaError('Error message exceeds maximum length', {
        code: 'limit_exceeded',
        path,
      })
    return { error }
  }

  function applyCheck(schema: z.ZodType, check: SchemaCheck): z.ZodType {
    const options = { ...params(check.error), abort: check.abort }
    if (schema instanceof z.ZodNumber) {
      if (check.op === 'positive' || check.op === 'int') return schema[check.op](options)
      if (check.op === 'min' || check.op === 'max') return schema[check.op](check.value, options)
    } else if (
      (schema instanceof z.ZodString || schema instanceof z.ZodArray) &&
      'value' in check
    ) {
      if (!Number.isSafeInteger(check.value) || check.value < 0)
        throw new SchemaError('Expected a non-negative integer length', { path })
      return schema[check.op](check.value, options)
    }
    throw new SchemaError(`Unsupported .${check.op}() on ${schema.type}`, { path })
  }

  function build(node: SchemaDefinition, property?: string, index?: string | number): z.ZodType {
    const depth = path.length
    if (property !== undefined) path.push(property)
    if (index !== undefined) path.push(index)
    try {
      let schema = buildNode(node)
      if ('checks' in node && node.checks)
        for (const check of node.checks) schema = applyCheck(schema, check)
      if (node.meta) schema = schema.meta({ ...node.meta })
      if (node.description !== undefined) schema = schema.describe(node.description)
      path.length = depth
      return schema
    } catch (cause) {
      if (cause instanceof SchemaError) throw cause
      throw new SchemaError(cause instanceof Error ? cause.message : 'Invalid Zod schema', {
        code: node.type === 'discriminatedUnion' ? 'invalid_discriminator' : 'invalid_definition',
        path,
        cause,
      })
    }
  }

  function propertyLimit(count: number) {
    if (count > limits.maxObjectProperties)
      throw new SchemaError(
        `Object exceeds maximum property count (${limits.maxObjectProperties})`,
        { code: 'limit_exceeded', path },
      )
  }

  function shape(properties: Readonly<Record<string, SchemaDefinition>>) {
    const fields = Object.entries(properties)
    propertyLimit(fields.length)
    return Object.fromEntries(
      fields.map(([name, field]) => {
        // A missing field must never resolve to an inherited method.
        if (Object.hasOwn(Object.prototype, name)) {
          throw new SchemaError(`Reserved object field '${name}'`, {
            code: 'reserved_field',
            path: [...path, 'properties', name],
          })
        }
        return [name, build(field, 'properties', name)]
      }),
    )
  }

  function objectSchema(inner: SchemaDefinition) {
    const object = build(inner, 'inner')
    if (!(object instanceof z.ZodObject))
      throw new SchemaError('Expected an object schema', { path })
    return object
  }

  function buildNode(node: SchemaDefinition): z.ZodType {
    const options = params(node.error)
    switch (node.type) {
      case 'string':
        return z.string(options)
      case 'number':
        return node.integer ? z.int(options) : z.number(options)
      case 'array':
        return z.array(build(node.element, 'element'), options)
      case 'boolean':
        return z.boolean(options)
      case 'null':
        return z.null(options)
      case 'literal':
        return Array.isArray(node.value)
          ? z.literal(node.value, options)
          : z.literal(node.value as Scalar, options)
      case 'enum':
        return z.enum(node.values, options)
      case 'object':
      case 'strictObject':
      case 'looseObject':
        return z[node.type](shape(node.properties), options)
      case 'strict':
      case 'strip':
      case 'loose':
        return objectSchema(node.inner)[node.type]()
      case 'extend':
      case 'safeExtend': {
        const object = objectSchema(node.inner)
        const additions = shape(node.properties)
        const result =
          node.type === 'extend' ? object.extend(additions) : object.safeExtend(additions)
        propertyLimit(Object.keys(result.shape).length)
        return result
      }
      // The runtime accepts boolean masks. Zod's generic types describe literal true keys.
      case 'pick':
      case 'omit':
        return objectSchema(node.inner)[node.type](node.mask as Record<string, true>)
      case 'partial': {
        const object = objectSchema(node.inner)
        return node.mask ? object.partial(node.mask as Record<string, true>) : object.partial()
      }
      case 'required': {
        const object = objectSchema(node.inner)
        return node.mask ? object.required(node.mask as Record<string, true>) : object.required()
      }
      case 'record': {
        const key = node.key ? build(node.key, 'key') : z.string()
        if (!(
          key instanceof z.ZodString ||
          key instanceof z.ZodEnum ||
          key instanceof z.ZodLiteral ||
          key instanceof z.ZodNumber
        ))
          throw new SchemaError('Expected a record key schema', { path })
        if (key instanceof z.ZodEnum || key instanceof z.ZodLiteral) {
          // An exhaustive record can materialize absent keys with undefined values.
          needsOutputCheck = true
          const keys = key instanceof z.ZodEnum ? key.options : key.values
          for (const name of keys)
            if (
              (typeof name !== 'number' && typeof name !== 'string') ||
              isUnsafeKey(String(name)) ||
              Object.hasOwn(Object.prototype, name)
            )
              throw new SchemaError('Invalid record key', { path: [...path, 'key'] })
        }
        return z.record(key as z.core.$ZodRecordKey, build(node.value, 'value'), options)
      }
      case 'tuple': {
        const items = node.items.map((item, index) => build(item, 'items', index))
        return items.length ? z.tuple([items[0], ...items.slice(1)], options) : z.tuple([], options)
      }
      case 'union':
      case 'discriminatedUnion': {
        if (node.options.length > limits.maxUnionOptions)
          throw new SchemaError(`Union exceeds maximum option count (${limits.maxUnionOptions})`, {
            code: 'limit_exceeded',
            path,
          })
        const branches = node.options.map((branch, index) => build(branch, 'options', index))
        if (node.type === 'union') return z.union(branches, options)
        if (isUnsafeKey(node.discriminator))
          throw new SchemaError('Unsafe discriminator', {
            code: 'invalid_discriminator',
            path: [...path, 'discriminator'],
          })
        const objects = branches.map((branch, index) => {
          if (!(branch instanceof z.ZodObject || branch instanceof z.ZodDiscriminatedUnion))
            throw new SchemaError('Expected an object or tagged union branch', {
              code: 'invalid_discriminator',
              path: [...path, 'options', index],
            })
          return branch
        })
        const union = z.discriminatedUnion(
          node.discriminator,
          [objects[0], ...objects.slice(1)],
          options,
        )
        // A symbol cannot match a JSON tag. Warm Zod's lazy discriminator map
        // and surface duplicate or missing tags before accepting any document.
        union.validate({ [node.discriminator]: Symbol() }, { jitless: true })
        return union
      }
      case 'optional':
      case 'nullable':
        return build(node.inner, 'inner')[node.type]()
      case 'refine':
        return build(node.inner, 'inner').refine(
          compileCallback(node.predicate, 'refine', limits),
          { ...options, abort: node.abort, ...(node.path ? { path: [...node.path] } : {}) },
        )
      case 'default':
      case 'prefault': {
        needsOutputCheck = true
        const schema = build(node.inner, 'inner')
        const value = node.value
        // Zod chooses whether to parse the fallback. Keep the literal intact.
        if (value === null || typeof value !== 'object') return schema[node.type](value)
        const size = { nodes: 0, length: 0 }
        checkDefinitionInput(value, limits, size)
        return schema[node.type](() => materialize(value, size))
      }
    }
  }

  const schema = build(definition)
  function parseDocument(value: unknown) {
    const previous = remaining
    if (needsOutputCheck) remaining = { nodes: limits.maxInputNodes, length: limits.maxInputLength }
    try {
      return schema.safeParse(value, { jitless: true })
    } finally {
      remaining = previous
    }
  }
  return { schema, needsOutputCheck, parseDocument }
}
