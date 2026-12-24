import {
  type BinaryExpression,
  type ExpressionNode,
  isIdentifierName,
  type Property,
  type TemplateElement,
  type UnaryExpression,
} from 'pure-expr'
import { isBinaryOperator, isLogicalOperator, isUnaryOperator } from 'pure-expr/embedded'

import { SchemaError, type SchemaLimits } from './definition.js'

export type CallbackBinary = Exclude<BinaryExpression['operator'], 'in' | 'instanceof'>
export type CallbackUnary = UnaryExpression['operator']
export function isCallbackBinary(op: unknown): op is CallbackBinary {
  return isBinaryOperator(op) && op !== 'in' && op !== 'instanceof'
}
export const isCallbackUnary = isUnaryOperator

// ESTree printers emit template raw text verbatim. Generate it only from cooked data.
export function templateRaw(cooked: string): string {
  return JSON.stringify(cooked)
    .slice(1, -1)
    .replace(/`|\$\{/gu, '\\$&')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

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
export function readAst(input: unknown, limits: SchemaLimits, constant = false): ExpressionNode {
  let remaining = limits.maxAstNodes
  let remainingTemplateLength = limits.maxDefinitionLength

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

  function identifier(value: unknown, depth: number) {
    const result = expression(value, depth)
    if (result.type !== 'Identifier') throw invalidAst('Expected a simple identifier')
    return result
  }

  function quasi(value: unknown, depth: number): TemplateElement {
    const item = node(value, depth)
    const text = field(item, 'value')
    const tail = field(item, 'tail')
    if (
      field(item, 'type') !== 'TemplateElement' ||
      typeof tail !== 'boolean' ||
      !text ||
      typeof text !== 'object' ||
      Array.isArray(text)
    )
      throw invalidAst('Expected a template element')
    const cooked = field(text, 'cooked')
    if (typeof cooked !== 'string') throw invalidAst('Expected cooked template text')
    // Charge repeated quasis before allocating escaped strings.
    remainingTemplateLength -= cooked.length
    if (remainingTemplateLength < 0)
      throw new SchemaError(
        `Template text exceeds maximum length (${limits.maxDefinitionLength})`,
        {
          code: 'limit_exceeded',
        },
      )
    return { type: 'TemplateElement', tail, value: { cooked, raw: templateRaw(cooked) } }
  }

  function expression(value: unknown, depth: number): ExpressionNode {
    const item = node(value, depth)
    const type = field(item, 'type')
    if (constant && (type === 'ArrowFunctionExpression' || type === 'CallExpression'))
      throw invalidAst('Calls and functions are not allowed in constant expressions')
    switch (type) {
      case 'Identifier': {
        const name = field(item, 'name')
        checkStringLength(name)
        if (typeof name !== 'string' || !isIdentifierName(name)) {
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
      case 'ArrowFunctionExpression': {
        const id = field(item, 'id')
        if (
          (id !== undefined && id !== null) ||
          field(item, 'expression') !== true ||
          flag(item, 'async') ||
          flag(item, 'generator')
        )
          throw invalidAst('Expected a synchronous expression-bodied arrow function')
        return {
          type,
          expression: true,
          async: false,
          generator: false,
          params: list(field(item, 'params'), depth + 1, identifier, 1),
          body: expression(field(item, 'body'), depth + 1),
        }
      }
      case 'UnaryExpression': {
        const operator = field(item, 'operator')
        if (!isCallbackUnary(operator) || field(item, 'prefix') !== true) {
          throw invalidAst('Expected a supported prefix operator')
        }
        return {
          type,
          operator,
          prefix: true,
          argument: expression(field(item, 'argument'), depth + 1),
        }
      }
      case 'BinaryExpression': {
        const operator = field(item, 'operator')
        if (!isCallbackBinary(operator)) throw invalidAst('Unsupported binary operator')
        return {
          type,
          operator,
          left: expression(field(item, 'left'), depth + 1),
          right: expression(field(item, 'right'), depth + 1),
        }
      }
      case 'LogicalExpression': {
        const operator = field(item, 'operator')
        if (!isLogicalOperator(operator)) throw invalidAst('Unsupported logical operator')
        return {
          type,
          operator,
          left: expression(field(item, 'left'), depth + 1),
          right: expression(field(item, 'right'), depth + 1),
        }
      }
      case 'ConditionalExpression':
        return {
          type,
          test: expression(field(item, 'test'), depth + 1),
          consequent: expression(field(item, 'consequent'), depth + 1),
          alternate: expression(field(item, 'alternate'), depth + 1),
        }
      case 'TemplateLiteral': {
        const quasis = list(field(item, 'quasis'), depth + 1, quasi)
        const expressions = list(field(item, 'expressions'), depth + 1, expression)
        if (
          quasis.length !== expressions.length + 1 ||
          quasis.some((part, index) => part.tail !== (index === expressions.length))
        )
          throw invalidAst('Invalid template element count or tail')
        return { type, quasis, expressions }
      }
      case 'CallExpression':
        return {
          type,
          callee: expression(field(item, 'callee'), depth + 1),
          arguments: list(field(item, 'arguments'), depth + 1, expression, 3),
          optional: flag(item, 'optional'),
        }
      case 'MemberExpression':
        if (field(item, 'computed') !== false) throw invalidAst('Expected static member access')
        return {
          type,
          object: expression(field(item, 'object'), depth + 1),
          property: identifier(field(item, 'property'), depth + 1),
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
