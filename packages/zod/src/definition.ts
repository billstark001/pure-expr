import type { AstNode } from 'pure-expr'

import type { SchemaCallback } from './callback.js'
import { type InputLimits, inspectInput, type JSONSize } from './input.js'
import type { SchemaScope } from './scope.js'

export type Scalar = string | number | boolean | null
interface JSONArray extends ReadonlyArray<JSONValue> {}
export type JSONValue = Scalar | JSONArray | { readonly [key: string]: JSONValue }
export type SchemaMetadata = Readonly<Record<string, JSONValue>>
export type SchemaMessage = string | SchemaCallback

type LengthBounds = { minLength?: number; maxLength?: number }
type NumberBounds = { min?: number; max?: number; integer?: boolean; positive?: boolean }

export type SchemaCheck = { error?: SchemaMessage; abort?: boolean } & (
  | { op: 'min' | 'max' | 'length'; value: number }
  | { op: 'positive' | 'int' }
)

type Shape = Readonly<Record<string, SchemaDefinition>>
type Mask = Readonly<Record<string, boolean>>
type Method = { inner: SchemaDefinition; error?: never }
type OrderedChecks = { checks?: readonly SchemaCheck[] }

/** JSON representation of the supported schema language. No functions or host objects. */
export type SchemaDefinition = {
  description?: string
  meta?: SchemaMetadata
  error?: SchemaMessage
} & (
  | ({ type: 'string' } & LengthBounds & OrderedChecks)
  | ({ type: 'number' } & NumberBounds & OrderedChecks)
  | { type: 'boolean' | 'null' }
  | { type: 'literal'; value: Scalar | readonly Scalar[] }
  | { type: 'enum'; values: readonly string[] }
  | { type: 'object' | 'strictObject' | 'looseObject'; properties: Shape }
  | (Method & { type: 'extend' | 'safeExtend'; properties: Shape })
  | (Method & { type: 'pick' | 'omit'; mask: Mask })
  | (Method & { type: 'partial' | 'required'; mask?: Mask })
  | (Method & { type: 'strict' | 'strip' | 'loose' })
  | ({ type: 'array'; element: SchemaDefinition } & LengthBounds & OrderedChecks)
  | { type: 'record'; key?: SchemaDefinition; value: SchemaDefinition }
  | { type: 'tuple'; items: readonly SchemaDefinition[] }
  | { type: 'union'; options: readonly SchemaDefinition[] }
  | { type: 'discriminatedUnion'; discriminator: string; options: readonly SchemaDefinition[] }
  | { type: 'optional' | 'nullable'; inner: SchemaDefinition; error?: never }
  | (Method & { type: 'default' | 'prefault'; value: JSONValue })
  | {
      type: 'refine'
      inner: SchemaDefinition
      predicate: SchemaCallback
      abort?: boolean
      checks?: readonly SchemaCheck[]
      path?: readonly (string | number)[]
    }
)

type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T
export type SchemaDefinitionSnapshot = DeepReadonly<SchemaDefinition>

export interface SchemaLimits extends InputLimits {
  maxCallbackSteps: number
  maxMessageLength: number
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
  maxCallbackSteps: 256,
  maxMessageLength: 1024,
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

export interface SchemaOptions extends Partial<SchemaLimits> {
  scope?: SchemaScope
}

export function resolveOptions(options: SchemaOptions) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new RangeError('Expected a schema limits object')
  }
  const limits = { ...defaultSchemaLimits }
  let scope: SchemaScope | undefined
  for (const name of Reflect.ownKeys(options)) {
    const property = Object.getOwnPropertyDescriptor(options, name)
    if (!property || !Object.hasOwn(property, 'value'))
      throw new RangeError('Expected data properties in schema options')
    if (name === 'scope') {
      scope = property.value
      continue
    }
    if (!Object.hasOwn(defaultSchemaLimits, name)) {
      throw new RangeError(`Unknown schema limit '${String(name)}'`)
    }
    const key = name as keyof SchemaLimits
    const value = property.value
    if (value === undefined || !Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`${key} must be a non-negative safe integer`)
    }
    limits[key] = value
  }
  if (limits.maxAstDepth > 128) throw new RangeError('maxAstDepth must not exceed 128')
  if (limits.maxDefinitionDepth > 128)
    throw new RangeError('maxDefinitionDepth must not exceed 128')
  return { limits, scope }
}

export type SchemaErrorCode =
  | 'invalid_scope'
  | 'invalid_callback'
  | 'invalid_syntax'
  | 'invalid_ast'
  | 'invalid_expression'
  | 'invalid_definition'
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

export function checkDefinitionInput(input: unknown, limits: SchemaLimits, size?: JSONSize) {
  const error = inspectInput(
    input,
    {
      maxInputDepth: limits.maxDefinitionDepth,
      maxInputNodes: limits.maxDefinitionNodes,
      maxInputLength: limits.maxDefinitionLength,
    },
    size,
  )
  if (error) {
    throw new SchemaError(`Invalid schema definition: ${error.message}`, {
      code: error.limit ? 'limit_exceeded' : 'invalid_definition',
    })
  }
}
