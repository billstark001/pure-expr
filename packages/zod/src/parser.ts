import {
  type AstNode,
  createLocationResolver,
  type ExpressionNode,
  JSLexError,
  JSParseError,
  JSParseLimitError,
  parseExpression,
} from 'pure-expr'

import { elements, fail, fields, isRecord, readArguments } from './arguments.js'
import { normalizeCallback } from './callback.js'
import { metadata } from './definition-input.js'
import {
  type SchemaCheck,
  type SchemaDefinition,
  SchemaError,
  type SchemaLimits,
} from './definition.js'
import { createScope, type SchemaScope } from './scope.js'

type Lower = (node: ExpressionNode) => SchemaDefinition
type Arguments = ReturnType<typeof readArguments>

function constraint(inner: SchemaDefinition, check: SchemaCheck, at: AstNode): SchemaDefinition {
  if (
    inner.type !== 'number' &&
    inner.type !== 'string' &&
    inner.type !== 'array' &&
    inner.type !== 'refine'
  )
    fail(at, `Unsupported .${check.op}() on ${inner.type}`)
  // Zod runs checks in the order supplied, even when a later check is stricter.
  return { ...inner, checks: [...(inner.checks ?? []), check] }
}

function wrap(
  method: 'array' | 'optional' | 'nullable' | 'nullish',
  inner: SchemaDefinition,
): SchemaDefinition {
  if (method === 'array') return { type: method, element: inner }
  if (method === 'nullish') return { type: 'optional', inner: { type: 'nullable', inner } }
  return { type: method, inner }
}

/** Resolve each scope once per entry point. Only the main expression supplies editor locations. */
export function lower(
  root: ExpressionNode,
  limits: SchemaLimits,
  scope?: SchemaScope,
  locations?: WeakMap<object, NonNullable<AstNode['loc']>>,
): SchemaDefinition {
  const bindings = createScope(scope, limits, (source) => lowerTree(parseSource(source, limits)))
  const read = readArguments(bindings.variables, limits)
  function lowerTree(tree: ExpressionNode, track = false) {
    let depth = 0
    function visit(node: ExpressionNode): SchemaDefinition {
      depth++
      const definition =
        node.type === 'Identifier'
          ? bindings.schema(node.name, depth)
          : lowerCall(node, visit, read)
      depth--
      if (track && node.loc) locations?.set(definition, node.loc)
      return definition
    }
    return visit(tree)
  }
  return lowerTree(root, true)
}

/** Interpret static calls only. Never look up a method on a host value. */
function lowerCall(node: ExpressionNode, lower: Lower, read: Arguments): SchemaDefinition {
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
  function arity(count: number, optional = false) {
    if (args.length !== count && !(optional && args.length === count + 1))
      fail(
        property,
        `${method} expects ${count}${optional ? ' or ' + (count + 1) : ''} argument(s)`,
      )
  }
  function message(count: number, kind: 'factory' | 'check' = 'factory') {
    arity(count, true)
    return read.options(args[count], kind)
  }

  if (object.type === 'Identifier' && object.name === 'z') {
    switch (method) {
      case 'string':
      case 'number':
      case 'boolean':
      case 'null':
        return { type: method, ...message(0) }
      case 'int':
        return { type: 'number', integer: true, ...message(0) }
      case 'literal': {
        const extra = message(1)
        const value = read.json(args[0])
        if (
          value !== null &&
          typeof value === 'object' &&
          (!Array.isArray(value) || value.some((item) => item !== null && typeof item === 'object'))
        )
          fail(args[0], 'Expected a scalar or a list of scalars')
        return {
          type: method,
          ...extra,
          value: value as Extract<SchemaDefinition, { type: 'literal' }>['value'],
        }
      }
      case 'enum': {
        const extra = message(1)
        const values = read.json(args[0])
        if (!Array.isArray(values) || values.some((v) => typeof v !== 'string'))
          fail(args[0], 'Expected a list of string literals')
        return { type: method, values, ...extra }
      }
      case 'object':
      case 'strictObject':
      case 'looseObject':
        if (args.length === 0) return { type: method, properties: {} }
        return { type: method, ...message(1), properties: fields(args[0], lower) }
      case 'array':
        return { type: 'array', ...message(1), element: lower(args[0]) }
      case 'optional':
      case 'nullable':
      case 'nullish':
        arity(1)
        return wrap(method, lower(args[0]))
      case 'record': {
        const extra = message(2)
        const key = lower(args[0])
        return { type: method, key, value: lower(args[1]), ...extra }
      }
      case 'tuple':
        return { type: method, ...message(1), items: elements(args[0]).map(lower) }
      case 'union':
        return { type: method, ...message(1), options: elements(args[0]).map(lower) }
      case 'discriminatedUnion':
        return {
          type: method,
          ...message(2),
          discriminator: read.string(args[0]),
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
    case 'gte':
    case 'lte': {
      const extra = message(1, 'check')
      const value = read.scalar(args[0])
      if (typeof value !== 'number') fail(args[0], 'Expected a numeric bound')
      const op = method === 'gte' ? 'min' : method === 'lte' ? 'max' : method
      if (method === 'gte' || method === 'lte') {
        let base = inner
        while (base.type === 'refine') base = base.inner
        if (base.type !== 'number') fail(property, `.${method}() requires a number schema`)
      }
      return constraint(inner, { op, value, ...extra }, property)
    }
    case 'nonempty':
    case 'nonnegative':
    case 'nonpositive': {
      let base = inner
      while (base.type === 'refine') base = base.inner
      if (
        method === 'nonempty'
          ? base.type !== 'string' && base.type !== 'array'
          : base.type !== 'number'
      )
        fail(property, `Unsupported .${method}() on ${base.type}`)
      return constraint(
        inner,
        {
          op: method === 'nonpositive' ? 'max' : 'min',
          value: method === 'nonempty' ? 1 : 0,
          ...message(0, 'check'),
        },
        property,
      )
    }
    case 'int':
    case 'positive':
      return constraint(inner, { op: method, ...message(0, 'check') }, property)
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
    case 'strip':
    case 'passthrough':
    case 'loose':
      arity(0)
      return { type: method === 'passthrough' ? 'loose' : method, inner }
    case 'extend':
    case 'safeExtend':
      arity(1)
      return { type: method, inner, properties: fields(args[0], lower) }
    case 'partial':
    case 'required':
    case 'pick':
    case 'omit': {
      if ((method === 'partial' || method === 'required') && !args.length)
        return { type: method, inner }
      arity(1)
      const mask = read.json(args[0])
      if (!isRecord(mask) || Object.values(mask).some((v) => typeof v !== 'boolean'))
        fail(args[0], 'Expected a boolean field mask')
      return { type: method, inner, mask: mask as Record<string, boolean> }
    }
    case 'prefault':
    case 'default': {
      arity(1)
      const arg = args[0]
      if (arg.type === 'ArrowFunctionExpression') {
        if (arg.params.length || arg.async || arg.generator || !arg.expression)
          fail(arg, 'Expected a zero-parameter default factory')
        return { type: method, inner, value: read.json(arg.body) }
      }
      return { type: method, inner, value: read.json(arg) }
    }
    case 'refine':
      arity(1, true)
      return {
        type: method,
        inner,
        predicate: normalizeCallback(args[0], 'refine', read.json),
        ...read.options(args[1], 'refine'),
      }
    case 'meta': {
      arity(1)
      const meta = read.json(args[0])
      if (!isRecord(meta)) fail(args[0], 'Expected a metadata object')
      // A later call must not be able to hide malformed metadata.
      if (inner.meta && !metadata.safeParse(inner.meta, { jitless: true }).success)
        fail(args[0], 'Invalid preceding metadata')
      const result = { ...inner, meta: { ...inner.meta, ...meta } }
      if (Object.hasOwn(meta, 'description')) delete result.description
      return result
    }
    case 'describe':
      arity(1)
      return { ...inner, description: read.string(args[0]) }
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
  return createLocationResolver(source)(start, end)
}

export function parseSource(source: string, limits: SchemaLimits): ExpressionNode {
  if (typeof source !== 'string')
    throw new SchemaError('Expected a schema expression string', { code: 'invalid_syntax' })
  try {
    return parseExpression(source, {
      locations: true,
      allowArrowFunctions: true,
      allowAssignments: false,
      allowRegexLiterals: false,
      allowTemplateLiterals: true,
      allowTaggedTemplates: false,
      maxSourceLength: limits.maxSourceLength,
      maxAstNodes: limits.maxAstNodes,
      maxAstDepth: limits.maxAstDepth,
      maxObjectProperties: limits.maxObjectProperties,
      maxCallArguments: 3,
    })
  } catch (cause) {
    throw new SchemaError(cause instanceof Error ? cause.message : 'Invalid schema expression', {
      code: cause instanceof JSParseLimitError ? 'limit_exceeded' : 'invalid_syntax',
      loc: syntaxLocation(source, cause),
      cause,
    })
  }
}
