import { z } from 'zod'

import { readAst } from './ast-input.js'
import { normalizeCallback } from './callback.js'
import {
  checkDefinitionInput,
  defaultSchemaLimits,
  type SchemaCheck,
  type SchemaDefinition,
  SchemaError,
  type SchemaLimits,
} from './definition.js'
import { isUnsafeKey } from './input.js'

// Treat saved definitions as untrusted. The same strict grammar checks both input paths.
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()])
// inspectInput has already bounded the entire definition. Re-read callbacks as
// untrusted trees, ignoring raw source spellings and rejecting free bindings.
function callback(kind: 'error' | 'refine') {
  return z.unknown().transform((value) =>
    normalizeCallback(
      readAst(value, {
        ...defaultSchemaLimits,
        maxAstDepth: 128,
        maxAstNodes: Number.MAX_SAFE_INTEGER,
        maxDefinitionLength: Number.MAX_SAFE_INTEGER,
      }),
      kind,
    ),
  )
}
const error = z.union([z.string(), callback('error')]).optional()
const length = z.int().nonnegative()
const abort = z.boolean().optional()
const check = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('min'), value: z.number(), error, abort }),
  z.strictObject({ op: z.literal('max'), value: z.number(), error, abort }),
  z.strictObject({ op: z.literal('length'), value: length, error, abort }),
  z.strictObject({ op: z.literal('int'), error, abort }),
  z.strictObject({ op: z.literal('positive'), error, abort }),
])
const checks = z.array(check).min(1).optional()
const bounds = { minLength: length.optional(), maxLength: length.optional(), checks }
// Zod merges metadata into JSON Schema. Do not let it replace validation keywords or IDs.
const metadataShape = {
  title: z.string(),
  description: z.string(),
  examples: z.array(z.json()),
  readOnly: z.boolean(),
  writeOnly: z.boolean(),
  deprecated: z.boolean(),
  widget: z.string(),
  label: z.string(),
  placeholder: z.string(),
  help: z.string(),
  group: z.string(),
  order: z.number(),
}
export const metadata = z
  .object(metadataShape)
  .partial()
  .catchall(z.json())
  .refine(
    (meta) =>
      Object.keys(meta).every(
        (key) => Object.hasOwn(metadataShape, key) || /^x-[a-zA-Z0-9_-]+$/.test(key),
      ),
    'Unsupported metadata key',
  )
const annotations = {
  description: z.string().optional(),
  meta: metadata.optional(),
}
const factory = { ...annotations, error }
const child: z.ZodType<SchemaDefinition> = z.lazy(() => definition)
const branches = z.array(child).min(1)
const properties = z.record(z.string(), child)
const mask = z.record(z.string(), z.boolean())
const method = { inner: child, ...annotations }
const definition: z.ZodType<SchemaDefinition> = z
  .discriminatedUnion('type', [
    z.strictObject({ type: z.literal('string'), ...bounds, ...factory }),
    z.strictObject({
      type: z.literal('number'),
      min: z.number().optional(),
      max: z.number().optional(),
      integer: z.boolean().optional(),
      positive: z.boolean().optional(),
      checks,
      ...factory,
    }),
    z.strictObject({ type: z.literal('boolean'), ...factory }),
    z.strictObject({ type: z.literal('null'), ...factory }),
    z.strictObject({
      type: z.literal('literal'),
      value: z.union([scalar, z.array(scalar).min(1)]),
      ...factory,
    }),
    z.strictObject({ type: z.literal('enum'), values: z.array(z.string()), ...factory }),
    z.strictObject({
      type: z.literal(['object', 'strictObject', 'looseObject']),
      properties,
      ...factory,
    }),
    z.strictObject({ type: z.literal(['extend', 'safeExtend']), properties, ...method }),
    z.strictObject({ type: z.literal(['pick', 'omit']), mask, ...method }),
    z.strictObject({ type: z.literal(['partial', 'required']), mask: mask.optional(), ...method }),
    z.strictObject({ type: z.literal(['strict', 'strip', 'loose']), ...method }),
    z.strictObject({ type: z.literal('array'), element: child, ...bounds, ...factory }),
    z.strictObject({ type: z.literal('record'), key: child.optional(), value: child, ...factory }),
    z.strictObject({ type: z.literal('tuple'), items: z.array(child), ...factory }),
    z.strictObject({ type: z.literal('union'), options: branches, ...factory }),
    z.strictObject({
      type: z.literal('discriminatedUnion'),
      discriminator: z.string(),
      options: branches,
      ...factory,
    }),
    z.strictObject({ type: z.literal('optional'), inner: child, ...annotations }),
    z.strictObject({ type: z.literal('nullable'), inner: child, ...annotations }),
    z.strictObject({ type: z.literal(['default', 'prefault']), value: z.json(), ...method }),
    z.strictObject({
      type: z.literal('refine'),
      inner: child,
      predicate: callback('refine'),
      checks,
      abort,
      path: z.array(z.union([z.string().refine((key) => !isUnsafeKey(key)), length])).optional(),
      ...factory,
    }),
  ])
  .transform((value) => {
    const node: SchemaDefinition = value
    if (node.type === 'record' && node.key === undefined) node.key = { type: 'string' }
    // Accept compact fields on hand-written definitions. Keep one ordered
    // representation for emitted code and native validation, including repeats.
    const prefix: SchemaCheck[] = []
    if (node.type === 'number') {
      if (node.integer === false) delete node.integer
      if (node.min !== undefined) prefix.push({ op: 'min', value: node.min })
      if (node.max !== undefined) prefix.push({ op: 'max', value: node.max })
      if (node.positive) prefix.push({ op: 'positive' })
      delete node.min
      delete node.max
      delete node.positive
    } else if (node.type === 'string' || node.type === 'array') {
      if (node.minLength !== undefined) prefix.push({ op: 'min', value: node.minLength })
      if (node.maxLength !== undefined) prefix.push({ op: 'max', value: node.maxLength })
      delete node.minLength
      delete node.maxLength
    } else return node
    if (prefix.length) node.checks = prefix.concat(node.checks ?? [])
    return node
  })

export function readDefinition(input: unknown, limits: SchemaLimits): SchemaDefinition {
  checkDefinitionInput(input, limits)
  const result = definition.safeParse(input, { jitless: true })
  if (!result.success) {
    const issue = result.error.issues[0]
    const where = issue.path.length ? ` at ${issue.path.join('.')}` : ''
    throw new SchemaError(`Invalid schema definition${where}: ${issue.message}`, {
      path: issue.path.filter((key) => typeof key !== 'symbol'),
      cause: result.error,
    })
  }
  return result.data
}
