import {
  type ArrowFunctionExpression,
  type ExpressionNode,
  type Identifier,
  isBindingIdentifier,
  JSEvaluator,
  type LogicalExpression,
  type MemberExpression,
  ownDataPropertyAccess,
  type TemplateElement,
} from 'pure-expr'

import {
  type CallbackBinary,
  type CallbackUnary,
  isCallbackBinary,
  isCallbackUnary,
  templateRaw,
} from './ast-input.js'
import type { ReadConstant } from './constant.js'
import { type Scalar, SchemaError, type SchemaLimits } from './definition.js'
import { isUnsafeKey } from './input.js'

type Kind = 'error' | 'refine'
type Member = {
  type: 'MemberExpression'
  object: Identifier | Member
  property: Identifier
  computed: false
  optional: false
}
type Body =
  | Identifier
  | Member
  | { type: 'Literal'; value: Scalar }
  | { type: 'UnaryExpression'; operator: CallbackUnary; prefix: true; argument: Body }
  | { type: 'BinaryExpression'; operator: CallbackBinary; left: Body; right: Body }
  | { type: 'LogicalExpression'; operator: LogicalExpression['operator']; left: Body; right: Body }
  | { type: 'ConditionalExpression'; test: Body; consequent: Body; alternate: Body }
  | { type: 'TemplateLiteral'; quasis: TemplateElement[]; expressions: Body[] }

export interface CallbackAst extends ArrowFunctionExpression {
  params: [Identifier]
  body: Body
}
type Snapshot<T> = T extends object ? { readonly [K in keyof T]: Snapshot<T[K]> } : T
export type SchemaCallback = Snapshot<CallbackAst>

const issueKeys = new Set([
  'code',
  'origin',
  'expected',
  'minimum',
  'maximum',
  'inclusive',
  'exact',
  'format',
])

// Keep Zod's input, schema instance and nested diagnostics outside the evaluator.
function diagnostics(issue: unknown) {
  const fields: Record<string, Scalar> = Object.create(null)
  if (issue && typeof issue === 'object') {
    for (const key of issueKeys) {
      const value = Object.getOwnPropertyDescriptor(issue, key)?.value
      if (typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value))
        fields[key] = value
    }
  }
  return fields
}

function fail(node: ExpressionNode, message: string): never {
  throw new SchemaError(message, { code: 'invalid_callback', loc: node.loc ?? undefined })
}

function literal(node: ExpressionNode, value: unknown): Body {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value < 0 || Object.is(value, -0)) {
      return {
        type: 'UnaryExpression',
        operator: '-',
        prefix: true,
        argument: { type: 'Literal', value: -value },
      }
    }
    return { type: 'Literal', value }
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return { type: 'Literal', value }
  }
  return fail(node, 'Expected a JSON scalar in a callback')
}

// Resolve static data paths once. Leave only the parameter and its checked fields in the AST.
function reference(
  node: Identifier | MemberExpression,
  parameter: string | undefined,
  name: string,
  readConstant?: ReadConstant,
): Body {
  const path: string[] = []
  let root: ExpressionNode = node
  while (root.type === 'MemberExpression') {
    if (root.computed || root.optional || root.property.type !== 'Identifier')
      fail(root, 'Only static callback fields are allowed')
    const key = root.property.name
    if (isUnsafeKey(key) || Object.hasOwn(Object.prototype, key))
      fail(root, 'Reserved callback field')
    path.unshift(key)
    root = root.object
  }
  if (root.type !== 'Identifier') fail(root, 'Expected a callback parameter or a scoped value')
  if (root.name === parameter) {
    if (name === 'issue' && (path.length !== 1 || !issueKeys.has(path[0])))
      fail(node, 'Expected a permitted issue field')
    let result: Identifier | Member = { type: 'Identifier', name }
    for (const key of path) {
      result = {
        type: 'MemberExpression',
        object: result,
        property: { type: 'Identifier', name: key },
        computed: false,
        optional: false,
      }
    }
    return result
  }
  if (root.name === 'undefined' && !path.length) return { type: 'Identifier', name: 'undefined' }
  if (!readConstant) fail(root, `Unknown callback identifier '${root.name}'`)
  return literal(node, readConstant(node))
}

/** Normalize already inspected syntax. Raw token spellings and host bindings never escape. */
export function normalizeCallback(
  node: ExpressionNode,
  kind: Kind,
  readConstant?: ReadConstant,
): CallbackAst {
  if (
    node.type !== 'ArrowFunctionExpression' ||
    !node.expression ||
    node.async ||
    node.generator ||
    node.params.length > 1
  )
    fail(node, 'Expected a synchronous expression arrow with at most one parameter')
  const parameter = node.params[0]
  if (parameter && (parameter.type !== 'Identifier' || !isBindingIdentifier(parameter.name)))
    fail(node, 'Expected a simple callback parameter')
  const binding = parameter?.name
  const name = kind === 'error' ? 'issue' : 'value'

  function visit(part: ExpressionNode): Body {
    const { type } = part
    switch (type) {
      case 'Literal':
        return literal(part, part.value)
      case 'Identifier':
      case 'MemberExpression':
        return reference(part, binding, name, readConstant)
      case 'UnaryExpression':
        if (!isCallbackUnary(part.operator) || !part.prefix) break
        return { type, operator: part.operator, prefix: true, argument: visit(part.argument) }
      case 'BinaryExpression':
        if (!isCallbackBinary(part.operator)) break
        return { type, operator: part.operator, left: visit(part.left), right: visit(part.right) }
      case 'LogicalExpression':
        return { type, operator: part.operator, left: visit(part.left), right: visit(part.right) }
      case 'ConditionalExpression':
        return {
          type,
          test: visit(part.test),
          consequent: visit(part.consequent),
          alternate: visit(part.alternate),
        }
      case 'TemplateLiteral': {
        const quasis = part.quasis.map(({ value, tail }): TemplateElement => {
          const cooked = value.cooked
          if (typeof cooked !== 'string') fail(part, 'Expected a cooked template')
          return { type: 'TemplateElement', tail, value: { cooked, raw: templateRaw(cooked) } }
        })
        return { type, quasis, expressions: part.expressions.map(visit) }
      }
    }
    return fail(part, 'Unsupported callback expression')
  }

  return {
    type: 'ArrowFunctionExpression',
    params: [{ type: 'Identifier', name }],
    body: visit(node.body),
    expression: true,
    async: false,
    generator: false,
  }
}

/** Return a detached ESTree node from a validated, canonical JSON snapshot. */
export function callbackAst(callback: SchemaCallback): CallbackAst {
  return JSON.parse(JSON.stringify(callback))
}

// Never let an operator implicitly stringify a document subtree or invoke user coercions.
class Container {
  constructor(readonly data: object) {}
  [Symbol.toPrimitive](): never {
    throw new TypeError('Cannot coerce a callback container')
  }
}

export function compileCallback(
  callback: SchemaCallback,
  kind: 'refine',
  limits: SchemaLimits,
): (value: unknown) => boolean
export function compileCallback(
  callback: SchemaCallback,
  kind: 'error',
  limits: SchemaLimits,
): (issue: unknown) => string | undefined
export function compileCallback(callback: SchemaCallback, kind: Kind, limits: SchemaLimits) {
  const containers = new WeakMap<object, Container>()
  function expose(value: unknown) {
    if (typeof value === 'function') throw new TypeError('Unexpected callback function')
    if (!value || typeof value !== 'object') return value
    let view = containers.get(value)
    if (!view) {
      view = new Container(value)
      containers.set(value, view)
    }
    return view
  }

  const evaluate = new JSEvaluator(undefined, {
    writes: 'deny',
    allowCalls: false,
    allowRegexLiterals: false,
    maxSteps: limits.maxCallbackSteps,
    propertyAccess(context) {
      const { target } = context
      return expose(
        ownDataPropertyAccess(
          target instanceof Container ? { ...context, target: target.data } : context,
        ),
      )
    },
  }).compile(callback.body as Body)

  return (value: unknown) => {
    try {
      const result = evaluate(
        kind === 'error' ? { issue: diagnostics(value) } : { value: expose(value) },
      )
      if (kind === 'refine') return Boolean(result)
      if (typeof result === 'string' && result.length <= limits.maxMessageLength) return result
    } catch {
      // Missing nested fields, invalid coercions and step limits fail closed.
    }
    return kind === 'refine' ? false : undefined
  }
}
