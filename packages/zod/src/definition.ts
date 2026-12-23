import type { AstNode } from 'pure-expr'
import { z } from 'zod'

import { type InputLimits, inspectInput } from './input.js'

type Scalar = string | number | boolean | null
type LengthBounds = { minLength?: number; maxLength?: number }

/** The native validator and the ESTree printer must agree on exact-length checks. */
export function exactLength({ minLength, maxLength }: LengthBounds): number | undefined {
  return Object.is(minLength, maxLength) ? minLength : undefined
}

/** JSON representation of the supported schema language. No functions or host objects. */
export type SchemaDefinition = { description?: string } & (
  | ({ type: 'string' } & LengthBounds)
  | { type: 'number'; min?: number; max?: number; integer?: boolean; positive?: boolean }
  | { type: 'boolean' | 'null' }
  | { type: 'literal'; value: Scalar }
  | { type: 'enum'; values: readonly string[] }
  | { type: 'object'; properties: Readonly<Record<string, SchemaDefinition>> }
  | ({ type: 'array'; element: SchemaDefinition } & LengthBounds)
  | { type: 'record'; value: SchemaDefinition }
  | { type: 'tuple'; items: readonly SchemaDefinition[] }
  | { type: 'union'; options: readonly SchemaDefinition[] }
  | { type: 'discriminatedUnion'; discriminator: string; options: readonly SchemaDefinition[] }
  | { type: 'optional' | 'nullable'; inner: SchemaDefinition }
  | { type: 'default'; inner: SchemaDefinition; value: Scalar }
)

type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T
export type SchemaDefinitionSnapshot = DeepReadonly<SchemaDefinition>

export interface SchemaLimits extends InputLimits {
  maxSourceLength: number
  maxDefinitionLength: number
  maxDefinitionNodes: number
  maxDefinitionDepth: number
  maxAstNodes: number
  maxAstDepth: number
  maxObjectProperties: number
  maxUnionOptions: number
}

export const defaultSchemaLimits: Readonly<SchemaLimits> = Object.freeze({
  maxSourceLength: 16_384,
  maxDefinitionLength: 65_536,
  maxDefinitionNodes: 4096,
  maxDefinitionDepth: 64,
  maxAstNodes: 4096,
  maxAstDepth: 64,
  maxObjectProperties: 128,
  maxUnionOptions: 16,
  maxInputNodes: 4096,
  maxInputDepth: 32,
  maxInputLength: 1_000_000,
})

export function resolveLimits(options: Partial<SchemaLimits>): SchemaLimits {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new RangeError('Expected a schema limits object')
  }
  const limits = { ...defaultSchemaLimits }
  for (const name of Reflect.ownKeys(options)) {
    if (!Object.hasOwn(defaultSchemaLimits, name)) {
      throw new RangeError(`Unknown schema limit '${String(name)}'`)
    }
    const key = name as keyof SchemaLimits
    const value = options[key]
    if (value === undefined || !Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`${key} must be a non-negative safe integer`)
    }
    limits[key] = value
  }
  if (limits.maxAstDepth > 128) throw new RangeError('maxAstDepth must not exceed 128')
  if (limits.maxDefinitionDepth > 128)
    throw new RangeError('maxDefinitionDepth must not exceed 128')
  return limits
}

export type SchemaErrorCode =
  | 'invalid_syntax'
  | 'invalid_ast'
  | 'invalid_expression'
  | 'invalid_definition'
  | 'invalid_bounds'
  | 'invalid_default'
  | 'duplicate_enum_value'
  | 'invalid_discriminator'
  | 'reserved_field'
  | 'limit_exceeded'

interface SchemaErrorOptions extends ErrorOptions {
  code?: SchemaErrorCode
  path?: readonly (string | number)[]
  loc?: NonNullable<AstNode['loc']>
}

/** A syntax or definition error, separate from Zod issues on the data being validated. */
export class SchemaError extends Error {
  readonly code: SchemaErrorCode
  /** Path in the normalized definition, when available. */
  readonly path?: readonly (string | number)[]
  /** Only the original source parser supplies trusted locations. */
  loc?: NonNullable<AstNode['loc']>

  constructor(message: string, options: SchemaErrorOptions = {}) {
    super(message, options)
    this.name = 'SchemaError'
    this.code = options.code ?? 'invalid_definition'
    this.path = options.path
    this.loc = options.loc
  }
}

// Treat saved definitions as untrusted. The same strict grammar checks both input paths.
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()])
const description = z.string().optional()
const length = z.int().nonnegative().optional()
const child: z.ZodType<SchemaDefinition> = z.lazy(() => definition)
const branches = z.array(child).min(2)
const definition: z.ZodType<SchemaDefinition> = z
  .discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('string'),
      minLength: length,
      maxLength: length,
      description,
    }),
    z.strictObject({
      type: z.literal('number'),
      min: z.number().optional(),
      max: z.number().optional(),
      integer: z.boolean().optional(),
      positive: z.boolean().optional(),
      description,
    }),
    z.strictObject({ type: z.literal('boolean'), description }),
    z.strictObject({ type: z.literal('null'), description }),
    z.strictObject({ type: z.literal('literal'), value: scalar, description }),
    z.strictObject({ type: z.literal('enum'), values: z.array(z.string()).min(1), description }),
    z.strictObject({
      type: z.literal('object'),
      properties: z.record(z.string(), child),
      description,
    }),
    z.strictObject({
      type: z.literal('array'),
      element: child,
      minLength: length,
      maxLength: length,
      description,
    }),
    z.strictObject({ type: z.literal('record'), value: child, description }),
    z.strictObject({ type: z.literal('tuple'), items: z.array(child), description }),
    z.strictObject({ type: z.literal('union'), options: branches, description }),
    z.strictObject({
      type: z.literal('discriminatedUnion'),
      discriminator: z.string(),
      options: branches,
      description,
    }),
    z.strictObject({ type: z.literal('optional'), inner: child, description }),
    z.strictObject({ type: z.literal('nullable'), inner: child, description }),
    z.strictObject({ type: z.literal('default'), inner: child, value: scalar, description }),
  ])
  .transform((node) => {
    // Disabled checks have no corresponding method call in a canonical expression.
    if (node.type === 'number') {
      if (node.integer === false) delete node.integer
      if (node.positive === false) delete node.positive
    }
    return node
  })

export function readDefinition(input: unknown, limits: SchemaLimits): SchemaDefinition {
  const error = inspectInput(input, {
    maxInputDepth: limits.maxDefinitionDepth,
    maxInputNodes: limits.maxDefinitionNodes,
    maxInputLength: limits.maxDefinitionLength,
  })
  if (error)
    throw new SchemaError(`Invalid schema definition: ${error.message}`, {
      code: error.limit ? 'limit_exceeded' : 'invalid_definition',
    })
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
