import type { AstNode, Identifier } from 'pure-expr'
import { z } from 'zod'

import { readAst } from './ast-input.js'
import { buildSchema } from './compiler.js'
import { readDefinition } from './definition-input.js'
import {
  checkDefinitionInput,
  resolveOptions,
  type SchemaDefinition,
  type SchemaDefinitionSnapshot,
  SchemaError,
  type SchemaLimits,
  type SchemaOptions,
} from './definition.js'
import { type SchemaExpression, toESTree } from './estree.js'
import { checkInput } from './input.js'
import { toJSONSchema } from './json-schema.js'
import { lower, parseSource } from './parser.js'
import { readBindings } from './scope.js'

export {
  defaultSchemaLimits,
  type JSONValue,
  type SchemaCheck,
  type SchemaDefinition,
  type SchemaDefinitionSnapshot,
  SchemaError,
  type SchemaErrorCode,
  type SchemaLimits,
  type SchemaMessage,
  type SchemaMetadata,
  type SchemaOptions,
} from './definition.js'
export type { SchemaCallback } from './callback.js'
export type { SchemaScope } from './scope.js'
export type { SchemaExpression } from './estree.js'

export interface ParsedSchema<
  T extends SchemaExpression | Identifier = SchemaExpression | Identifier,
> {
  readonly source: string
  /** Original calls, raw literal spellings and ESTree locations. */
  readonly ast: T
  readonly definition: SchemaDefinitionSnapshot
  /** Validator for the original expression. Recompile the AST after editing it. */
  readonly compiled: CompiledSchema
}

export interface CompiledSchema {
  /** A frozen JSON snapshot suitable for saving and recompiling. */
  readonly definition: SchemaDefinitionSnapshot
  /** Check acceptance without returning the parsed document or diagnostics. */
  validate(input: unknown): boolean
  /** Check the JSON input limits before running the schema. */
  safeParse(input: unknown): z.ZodSafeParseResult<unknown>
  /** Like safeParse, but throw a ZodError on failure. */
  parse(input: unknown): unknown
  /** Access the native schema, without the JSON preflight or input budgets. */
  toZod(): z.ZodType
  /** Emit a fresh, normalized Zod expression for ESTree consumers. */
  toESTree(): SchemaExpression
  /** Export the native Zod input or output contract. Defaults to output. */
  toJSONSchema(options?: z.core.ToJSONSchemaParams): z.core.JSONSchema.BaseSchema
}

/** Inspect one complete, checked schema expression without normalizing the source tree. */
export function parseSchema(
  source: string,
  options?: Partial<SchemaLimits> & { scope?: undefined },
): ParsedSchema<SchemaExpression>
export function parseSchema(source: string, options: SchemaOptions): ParsedSchema
export function parseSchema(source: string, options: SchemaOptions = {}): ParsedSchema {
  const { limits, scope } = resolveOptions(options)
  const ast = parseSource(source, limits)
  const locations = new WeakMap<object, NonNullable<AstNode['loc']>>()
  const input = lower(ast, limits, scope, locations)
  try {
    const compiled = compile(input, limits)
    // Successful lowering establishes the narrower, printer-compatible grammar.
    return {
      source,
      ast: ast as SchemaExpression | Identifier,
      definition: compiled.definition,
      compiled,
    }
  } catch (error) {
    // The definition reader copies its input. Follow the failing path on the
    // original lowered tree to find the closest enclosing source expression.
    if (error instanceof SchemaError) {
      let node: unknown = input
      error.loc = locations.get(input)
      for (const key of error.path ?? []) {
        if (!node || typeof node !== 'object' || !Object.hasOwn(node, key)) break
        node = (node as Record<string, unknown>)[key]
        if (node && typeof node === 'object') error.loc = locations.get(node) ?? error.loc
      }
    }
    throw error
  }
}

/** Compile a restricted Zod expression or a saved definition for repeated validation. */
export function compileSchema(
  input: string | SchemaDefinition,
  options: SchemaOptions = {},
): CompiledSchema {
  if (typeof input === 'string') return parseSchema(input, options).compiled
  const { limits, scope } = resolveOptions(options)
  // Saved definitions are closed. Validate the envelope but never resolve free names in them.
  if (scope !== undefined) readBindings(scope, limits)
  return compile(input, limits)
}

/** Compile an external ESTree expression, including trees loaded from JSON. */
export function compileSchemaAst(ast: unknown, options: SchemaOptions = {}): CompiledSchema {
  const { limits, scope } = resolveOptions(options)
  return compile(lower(readAst(ast, limits), limits, scope), limits)
}

// The definition validator has already copied and bounded this JSON tree. Prevent
// later edits to the public snapshot from changing what the printer emits.
function freezeSnapshot(value: unknown): void {
  if (value === null || typeof value !== 'object') return
  for (const child of Object.values(value)) freezeSnapshot(child)
  Object.freeze(value)
}

function compile(input: SchemaDefinition, limits: SchemaLimits): CompiledSchema {
  const definition = readDefinition(input, limits)
  const { schema, needsOutputCheck, parseDocument } = buildSchema(definition, limits)
  // Callback normalization and shorthand expansion can increase the snapshot size.
  checkDefinitionInput(definition, limits)
  freezeSnapshot(definition)

  function invalid(message: string): z.ZodSafeParseError<unknown> {
    return { success: false, error: new z.ZodError([{ code: 'custom', path: [], message }]) }
  }

  function safeParse(value: unknown): z.ZodSafeParseResult<unknown> {
    const message = checkInput(value, limits)
    if (message) return invalid(message)
    let result: z.ZodSafeParseResult<unknown>
    try {
      result = parseDocument(value)
    } catch (error) {
      if (error instanceof SchemaError && error.code === 'limit_exceeded')
        return invalid(`After applying defaults: ${error.message}`)
      throw error
    }
    // Defaults and exhaustive records can add fields or non-JSON values.
    if (needsOutputCheck && result.success) {
      const error = checkInput(result.data, limits)
      if (error) return invalid(`Invalid parsed output: ${error}`)
    }
    return result
  }

  return {
    definition,
    validate(value) {
      // Check the parsed output whenever Zod can add fields.
      if (needsOutputCheck) return safeParse(value).success
      return checkInput(value, limits) === undefined && schema.validate(value, { jitless: true })
    },
    safeParse,
    parse(value) {
      const result = safeParse(value)
      if (!result.success) throw result.error
      return result.data
    },
    toZod: () => schema,
    toESTree: () => toESTree(definition),
    toJSONSchema: (options) => toJSONSchema(schema, options),
  }
}
