import {
  type AstNode,
  type ExpressionNode,
  JSLexError,
  JSParseError,
  parseExpression,
} from 'pure-expr'

import { type SchemaDefinition, SchemaError, type SchemaLimits } from './definition.js'
import { isUnsafeKey } from './input.js'

function fail(node: AstNode, message: string): never {
  const position = node.loc?.start
  throw new SchemaError(
    position ? `${message} at ${position.line}:${position.column + 1}` : message,
    { code: 'invalid_expression', loc: node.loc ?? undefined },
  )
}

function scalar(node: ExpressionNode) {
  if (node.type === 'Literal') {
    const { value } = node
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  if (
    node.type === 'UnaryExpression' &&
    node.operator === '-' &&
    node.argument.type === 'Literal' &&
    typeof node.argument.value === 'number' &&
    Number.isFinite(node.argument.value)
  )
    return -node.argument.value
  return fail(node, 'Expected a JSON scalar literal')
}

function stringLiteral(node: ExpressionNode): string {
  const value = scalar(node)
  return typeof value === 'string' ? value : fail(node, 'Expected a string literal')
}

function elements(node: ExpressionNode): ExpressionNode[] {
  if (node.type !== 'ArrayExpression') fail(node, 'Expected an array literal')
  return node.elements.map((item) => {
    if (!item || item.type === 'SpreadElement')
      fail(node, 'Array holes and spreads are not allowed')
    return item
  })
}

type Lower = (node: ExpressionNode) => SchemaDefinition

function properties(node: ExpressionNode, lower: Lower): Record<string, SchemaDefinition> {
  if (node.type !== 'ObjectExpression') fail(node, 'Expected an object literal')
  const result: Record<string, SchemaDefinition> = Object.create(null)
  for (const field of node.properties) {
    if (field.type !== 'Property' || field.computed || field.shorthand) {
      fail(field, 'Expected a static field name and schema')
    }
    const key = field.key.type === 'Identifier' ? field.key.name : stringLiteral(field.key)
    if (isUnsafeKey(key)) fail(field, `Unsafe field name '${key}'`)
    if (Object.hasOwn(result, key)) fail(field, `Duplicate field '${key}'`)
    result[key] = lower(field.value)
  }
  return result
}

function bound(
  schema: SchemaDefinition,
  method: 'min' | 'max' | 'length',
  arg: AstNode,
  value: ReturnType<typeof scalar>,
): SchemaDefinition {
  if (typeof value !== 'number') fail(arg, 'Expected a numeric bound')
  if (schema.type === 'number' && method !== 'length') {
    if (method === 'min') schema.min = Math.max(value, schema.min ?? value)
    else schema.max = Math.min(value, schema.max ?? value)
  } else if (schema.type === 'string' || schema.type === 'array') {
    if (!Number.isSafeInteger(value) || value < 0)
      fail(arg, 'Expected a non-negative integer length')
    if (method !== 'max') schema.minLength = Math.max(value, schema.minLength ?? value)
    if (method !== 'min') schema.maxLength = Math.min(value, schema.maxLength ?? value)
  } else {
    fail(arg, `Unsupported .${method}() on ${schema.type}`)
  }
  return schema
}

function wrap(
  method: 'array' | 'optional' | 'nullable' | 'nullish',
  inner: SchemaDefinition,
): SchemaDefinition {
  if (method === 'array') return { type: method, element: inner }
  if (method === 'nullish') return { type: 'optional', inner: { type: 'nullable', inner } }
  return { type: method, inner }
}

/** Track source ranges separately from the serializable definition. */
export function lower(
  root: ExpressionNode,
  locations?: WeakMap<object, NonNullable<AstNode['loc']>>,
): SchemaDefinition {
  function visit(node: ExpressionNode): SchemaDefinition {
    const definition = lowerCall(node, visit)
    if (node.loc) locations?.set(definition, node.loc)
    return definition
  }
  return visit(root)
}

/** Interpret only static calls in the schema grammar. No evaluator or dynamic dispatch. */
function lowerCall(node: ExpressionNode, lower: Lower): SchemaDefinition {
  if (
    node.type !== 'CallExpression' ||
    node.optional ||
    node.callee.type !== 'MemberExpression' ||
    node.callee.optional ||
    node.callee.computed ||
    node.callee.property.type !== 'Identifier'
  )
    fail(node, 'Expected a static Zod call')
  const { object, property } = node.callee
  const method = property.name
  const args = node.arguments.map((arg) => {
    if (arg.type === 'SpreadElement') fail(arg, 'Spread arguments are not allowed')
    return arg
  })
  function arity(count: number) {
    if (args.length !== count) fail(property, `${method} expects ${count} argument(s)`)
  }

  if (object.type === 'Identifier' && object.name === 'z') {
    switch (method) {
      case 'string':
      case 'number':
      case 'boolean':
      case 'null':
        arity(0)
        return { type: method }
      case 'int':
        arity(0)
        return { type: 'number', integer: true }
      case 'literal':
        arity(1)
        return { type: method, value: scalar(args[0]) }
      case 'enum':
        arity(1)
        return { type: method, values: elements(args[0]).map(stringLiteral) }
      case 'object':
      case 'strictObject':
        arity(1)
        return { type: 'object', properties: properties(args[0], lower) }
      case 'array':
      case 'optional':
      case 'nullable':
      case 'nullish':
        arity(1)
        return wrap(method, lower(args[0]))
      case 'record': {
        arity(2)
        const key = lower(args[0])
        if (key.type !== 'string' || Object.keys(key).length !== 1) {
          fail(args[0], 'Record keys must be z.string()')
        }
        return { type: method, value: lower(args[1]) }
      }
      case 'tuple':
        arity(1)
        return { type: method, items: elements(args[0]).map(lower) }
      case 'union':
        arity(1)
        return { type: method, options: elements(args[0]).map(lower) }
      case 'discriminatedUnion':
        arity(2)
        return {
          type: method,
          discriminator: stringLiteral(args[0]),
          options: elements(args[1]).map(lower),
        }
      default:
        fail(property, `Unsupported Zod constructor 'z.${method}'`)
    }
  }

  const inner = lower(object)
  switch (method) {
    case 'min':
    case 'max':
    case 'length':
      arity(1)
      return bound(inner, method, args[0], scalar(args[0]))
    case 'nonempty':
      arity(0)
      if (inner.type !== 'string' && inner.type !== 'array')
        fail(property, '.nonempty() requires a string or array schema')
      return bound(inner, 'min', property, 1)
    case 'gte':
    case 'lte':
      arity(1)
      if (inner.type !== 'number') fail(property, `.${method}() requires a number schema`)
      return bound(inner, method === 'gte' ? 'min' : 'max', args[0], scalar(args[0]))
    case 'nonnegative':
    case 'nonpositive':
    case 'int':
    case 'positive':
      arity(0)
      if (inner.type !== 'number') fail(property, `.${method}() requires a number schema`)
      if (method === 'nonnegative') return bound(inner, 'min', property, 0)
      if (method === 'nonpositive') return bound(inner, 'max', property, 0)
      if (method === 'int') inner.integer = true
      else inner.positive = true
      return inner
    case 'array':
    case 'optional':
    case 'nullable':
    case 'nullish':
      arity(0)
      return wrap(method, inner)
    case 'or':
      arity(1)
      return { type: 'union', options: [inner, lower(args[0])] }
    case 'strict':
      arity(0)
      if (inner.type !== 'object') fail(property, '.strict() requires an object schema')
      return inner
    case 'default':
      arity(1)
      return { type: method, inner, value: scalar(args[0]) }
    case 'describe':
      arity(1)
      return { ...inner, description: stringLiteral(args[0]) }
    default:
      fail(property, `Unsupported schema method '.${method}'`)
  }
}

function syntaxLocation(source: string, error: unknown) {
  const start =
    error instanceof JSParseError
      ? error.start
      : error instanceof JSLexError
        ? error.pos
        : undefined
  if (start === undefined) return undefined
  const end = error instanceof JSParseError ? (error.end ?? start) : start + 1
  function position(offset: number) {
    const lines = source.slice(0, offset).split(/\r\n|[\r\n\u2028\u2029]/u)
    return { line: lines.length, column: lines[lines.length - 1].length }
  }
  return { start: position(start), end: position(end) }
}

export function parseSource(source: string, limits: SchemaLimits): ExpressionNode {
  if (typeof source !== 'string')
    throw new SchemaError('Expected a schema expression string', { code: 'invalid_syntax' })
  try {
    return parseExpression(source, {
      locations: true,
      allowArrowFunctions: false,
      allowAssignments: false,
      allowRegexLiterals: false,
      allowTemplateLiterals: false,
      allowTaggedTemplates: false,
      maxSourceLength: limits.maxSourceLength,
      maxAstNodes: limits.maxAstNodes,
      maxAstDepth: limits.maxAstDepth,
      maxObjectProperties: limits.maxObjectProperties,
      maxCallArguments: 2,
    })
  } catch (cause) {
    // pure-expr reports parser budgets as tokenless JSParseErrors with this prefix.
    const exceeded =
      cause instanceof JSParseError &&
      cause.start === undefined &&
      cause.message.startsWith('Expression exceeds maximum ')
    throw new SchemaError(cause instanceof Error ? cause.message : 'Invalid schema expression', {
      code: exceeded ? 'limit_exceeded' : 'invalid_syntax',
      loc: syntaxLocation(source, cause),
      cause,
    })
  }
}
