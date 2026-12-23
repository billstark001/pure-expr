import type { ExpressionNode, Property } from 'pure-expr'

import { SchemaError, type SchemaLimits } from './definition.js'

function invalidAst(message: string) {
  return new SchemaError(message, { code: 'invalid_ast' })
}

// Parsers may use custom prototypes and attach metadata (including parent links).
// Read only own data fields in the grammar. Never walk raw strings, comments or loc.
function field(node: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(node, name)
  if (!descriptor) return undefined
  if (!Object.hasOwn(descriptor, 'value')) throw invalidAst(`Unexpected AST accessor '${name}'`)
  return descriptor.value
}

function flag(node: object, name: string): boolean {
  const value = field(node, name)
  if (value === undefined) return false
  if (typeof value !== 'boolean') throw invalidAst(`Invalid AST flag '${name}'`)
  return value
}

/** Copy the supported ESTree subset, charging each occurrence before descending. */
export function readAst(input: unknown, limits: SchemaLimits): ExpressionNode {
  let remaining = limits.maxAstNodes

  function checkStringLength(value: unknown) {
    if (typeof value === 'string' && value.length > limits.maxDefinitionLength)
      throw new SchemaError(`AST string exceeds maximum length (${limits.maxDefinitionLength})`, {
        code: 'limit_exceeded',
      })
  }

  function node(input: unknown, depth: number): object {
    if (--remaining < 0)
      throw new SchemaError(`Exceeded maximum AST node count (${limits.maxAstNodes})`, {
        code: 'limit_exceeded',
      })
    if (depth > limits.maxAstDepth)
      throw new SchemaError(`Exceeded maximum AST depth (${limits.maxAstDepth})`, {
        code: 'limit_exceeded',
      })
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw invalidAst('Expected an AST node')
    return input
  }

  function list<T>(
    value: unknown,
    depth: number,
    visit: (value: unknown, depth: number) => T,
    max?: number,
  ): T[] {
    if (!Array.isArray(value)) throw invalidAst('Expected an array of AST nodes')
    const length = value.length
    if (max !== undefined && length > max)
      throw new SchemaError(`Too many AST entries (maximum ${max})`, { code: 'limit_exceeded' })
    if (length > remaining)
      throw new SchemaError(`Exceeded maximum AST node count (${limits.maxAstNodes})`, {
        code: 'limit_exceeded',
      })
    const result: T[] = []
    for (let i = 0; i < length; i++) result.push(visit(field(value, String(i)), depth))
    return result
  }

  function property(value: unknown, depth: number): Property {
    const item = node(value, depth)
    if (
      field(item, 'type') !== 'Property' ||
      field(item, 'kind') !== 'init' ||
      flag(item, 'computed') ||
      flag(item, 'method') ||
      flag(item, 'shorthand')
    )
      throw invalidAst('Expected a static object property')
    return {
      type: 'Property',
      kind: 'init',
      method: false,
      computed: false,
      shorthand: false,
      key: expression(field(item, 'key'), depth + 1),
      value: expression(field(item, 'value'), depth + 1),
    }
  }

  function expression(value: unknown, depth: number): ExpressionNode {
    const item = node(value, depth)
    const type = field(item, 'type')
    switch (type) {
      case 'Identifier': {
        const name = field(item, 'name')
        checkStringLength(name)
        if (
          typeof name !== 'string' ||
          !/^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u.test(name)
        ) {
          throw invalidAst('Expected a valid identifier')
        }
        return { type, name }
      }
      case 'Literal': {
        const literal = field(item, 'value')
        checkStringLength(literal)
        if (
          field(item, 'regex') !== undefined ||
          field(item, 'bigint') !== undefined ||
          !(
            literal === null ||
            typeof literal === 'boolean' ||
            typeof literal === 'string' ||
            (typeof literal === 'number' && Number.isFinite(literal))
          )
        ) {
          throw invalidAst('Expected a JSON scalar literal')
        }
        return { type, value: literal }
      }
      case 'UnaryExpression':
        if (field(item, 'operator') !== '-' || field(item, 'prefix') !== true) {
          throw invalidAst('Expected a prefix minus')
        }
        return {
          type,
          operator: '-',
          prefix: true,
          argument: expression(field(item, 'argument'), depth + 1),
        }
      case 'CallExpression':
        return {
          type,
          callee: expression(field(item, 'callee'), depth + 1),
          arguments: list(field(item, 'arguments'), depth + 1, expression, 2),
          optional: flag(item, 'optional'),
        }
      case 'MemberExpression':
        if (field(item, 'computed') !== false) throw invalidAst('Expected static member access')
        return {
          type,
          object: expression(field(item, 'object'), depth + 1),
          property: expression(field(item, 'property'), depth + 1),
          computed: false,
          optional: flag(item, 'optional'),
        }
      case 'ArrayExpression':
        return { type, elements: list(field(item, 'elements'), depth + 1, expression) }
      case 'ObjectExpression':
        return {
          type,
          properties: list(
            field(item, 'properties'),
            depth + 1,
            property,
            limits.maxObjectProperties,
          ),
        }
      default:
        throw invalidAst('Unsupported schema AST node')
    }
  }

  return expression(input, 1)
}
