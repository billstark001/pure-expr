import type { AstNode, BindingStore, ExpressionNode } from 'pure-expr'

import { normalizeCallback } from './callback.js'
import { createConstantReader } from './constant.js'
import {
  type JSONValue,
  type Scalar,
  SchemaError,
  type SchemaLimits,
  type SchemaMessage,
} from './definition.js'
import { isUnsafeKey } from './input.js'

export function fail(node: AstNode, message: string): never {
  const position = node.loc?.start
  throw new SchemaError(
    position ? `${message} at ${position.line}:${position.column + 1}` : message,
    { code: 'invalid_expression', loc: node.loc ?? undefined },
  )
}

export function elements(node: ExpressionNode): ExpressionNode[] {
  if (node.type !== 'ArrayExpression') fail(node, 'Expected an array literal')
  return node.elements.map((item) => {
    if (!item || item.type === 'SpreadElement')
      fail(node, 'Array holes and spreads are not allowed')
    return item
  })
}

/** Read a static object without evaluating keys, spreading values or resolving shorthand. */
export function fields<T>(
  node: ExpressionNode,
  read: (value: ExpressionNode) => T,
): Record<string, T> {
  if (node.type !== 'ObjectExpression') fail(node, 'Expected an object literal')
  const result: Record<string, T> = Object.create(null)
  for (const field of node.properties) {
    if (
      field.type !== 'Property' ||
      field.computed ||
      field.shorthand ||
      field.method ||
      field.kind !== 'init'
    ) {
      fail(field, 'Expected a static field name and value')
    }
    const key =
      field.key.type === 'Identifier'
        ? field.key.name
        : field.key.type === 'Literal' && typeof field.key.value === 'string'
          ? field.key.value
          : fail(field, 'Expected a string or identifier key')
    if (isUnsafeKey(key)) fail(field, `Unsafe field name '${key}'`)
    if (Object.hasOwn(result, key)) fail(field, `Duplicate field '${key}'`)
    result[key] = read(field.value)
  }
  return result
}

export function isRecord(value: JSONValue): value is Readonly<Record<string, JSONValue>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function readArguments(variables: BindingStore | undefined, limits: SchemaLimits) {
  const json = createConstantReader(variables, limits)

  function scalar(node: ExpressionNode): Scalar {
    const value = json(node)
    if (value !== null && typeof value === 'object') fail(node, 'Expected a JSON scalar')
    return value
  }

  function string(node: ExpressionNode): string {
    const value = scalar(node)
    return typeof value === 'string' ? value : fail(node, 'Expected a string')
  }

  function message(node: ExpressionNode): SchemaMessage {
    return node.type === 'ArrowFunctionExpression'
      ? normalizeCallback(node, 'error', json)
      : string(node)
  }

  function options(
    node: ExpressionNode | undefined,
    kind: 'factory' | 'check' | 'refine' = 'factory',
  ): {
    error?: SchemaMessage
    abort?: boolean
    path?: (string | number)[]
  } {
    if (!node) return {}
    if (node.type !== 'ObjectExpression') return { error: string(node) }
    const entries = fields(node, (child) => child)
    if (entries.error && entries.message) fail(node, 'Specify only one error message')
    for (const name of Object.keys(entries)) {
      if (
        name !== 'error' &&
        name !== 'message' &&
        !(kind === 'refine' && name === 'path') &&
        !(kind !== 'factory' && name === 'abort')
      )
        fail(node, `Unsupported option '${name}'`)
    }
    const error = entries.error ?? entries.message
    const result: { error?: SchemaMessage; abort?: boolean } = {}
    if (error) result.error = message(error)
    if (entries.abort) {
      const abort = json(entries.abort)
      if (typeof abort !== 'boolean') fail(entries.abort, 'Expected a boolean abort flag')
      result.abort = abort
    }
    if (!entries.path) return result
    const path = json(entries.path)
    if (
      !Array.isArray(path) ||
      path.some((key) =>
        typeof key === 'string' ? isUnsafeKey(key) : !Number.isSafeInteger(key) || key < 0,
      )
    )
      fail(entries.path, 'Expected a path of field names or array indices')
    return { ...result, path }
  }

  return { json, scalar, string, options }
}
