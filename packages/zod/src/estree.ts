import type {
  ArrayExpression,
  ArrowFunctionExpression,
  CallExpression,
  Identifier,
  Literal,
  MemberExpression,
  ObjectExpression,
  Property,
  UnaryExpression,
} from 'pure-expr'

import { isRecord } from './arguments.js'
import { type CallbackAst, callbackAst } from './callback.js'
import { type JSONValue, type SchemaDefinition, type SchemaMessage } from './definition.js'

// Narrow the recursive pure-expr nodes to the subset understood by ESTree printers.
type ScalarLiteral = Extract<Literal, { value: string | number | boolean | null }>

interface NegativeNumber extends UnaryExpression {
  operator: '-'
  argument: ScalarLiteral
}

interface SchemaArray extends ArrayExpression {
  elements: SchemaArgument[]
}

interface SchemaField extends Property {
  key: Identifier | ScalarLiteral
  value: SchemaArgument
  shorthand: false
  computed: false
}

interface SchemaObject extends ObjectExpression {
  properties: SchemaField[]
}

interface DefaultFactory extends ArrowFunctionExpression {
  params: []
  body: SchemaArgument
}

interface SchemaMember extends MemberExpression {
  object: Identifier | SchemaExpression
  property: Identifier
  computed: false
  optional: false
}

type SchemaArgument =
  | Identifier
  | ScalarLiteral
  | NegativeNumber
  | SchemaArray
  | SchemaObject
  | SchemaExpression
  | CallbackAst['body']
  | CallbackAst
  | DefaultFactory

/** A static Zod constructor or method call in the restricted ESTree grammar. */
export interface SchemaExpression extends CallExpression {
  callee: SchemaMember
  arguments: SchemaArgument[]
  optional: false
}

function literal(value: ScalarLiteral['value']): ScalarLiteral {
  return { type: 'Literal', value }
}

function scalar(value: ScalarLiteral['value']): ScalarLiteral | NegativeNumber {
  // ESTree keeps the sign outside the number literal, including for negative zero.
  if (typeof value === 'number' && (value < 0 || Object.is(value, -0))) {
    return { type: 'UnaryExpression', operator: '-', prefix: true, argument: literal(-value) }
  }
  return literal(value)
}

function field(name: string, value: SchemaArgument): SchemaField {
  return {
    type: 'Property',
    key: literal(name),
    value,
    kind: 'init',
    method: false,
    shorthand: false,
    computed: false,
  }
}

function object<T>(
  values: Readonly<Record<string, T>>,
  convert: (value: T) => SchemaArgument,
): SchemaObject {
  return {
    type: 'ObjectExpression',
    properties: Object.entries(values).map(([name, value]) => field(name, convert(value))),
  }
}

function array(elements: SchemaArgument[]): SchemaArray {
  return { type: 'ArrayExpression', elements }
}

function json(value: JSONValue): ScalarLiteral | NegativeNumber | SchemaArray | SchemaObject {
  if (isRecord(value)) return object(value, json)
  if (value !== null && typeof value === 'object') return array(value.map(json))
  return scalar(value)
}

function defaultValue(value: JSONValue): SchemaArgument {
  const body = json(value)
  if (body.type !== 'ObjectExpression' && body.type !== 'ArrayExpression') return body
  // Zod bypasses parsing on a missing value. Allocate the entire fallback on every use.
  return {
    type: 'ArrowFunctionExpression',
    params: [],
    body,
    expression: true,
    async: false,
    generator: false,
  }
}

function options(
  error?: SchemaMessage,
  path?: readonly (string | number)[],
  abort?: boolean,
): SchemaObject[] {
  const properties: SchemaField[] = []
  if (error !== undefined)
    properties.push(field('error', typeof error === 'string' ? literal(error) : callbackAst(error)))
  if (abort !== undefined) properties.push(field('abort', literal(abort)))
  if (path !== undefined) properties.push(field('path', json(path)))
  return properties.length ? [{ type: 'ObjectExpression', properties }] : []
}

function call(
  object: Identifier | SchemaExpression,
  name: string,
  ...args: SchemaArgument[]
): SchemaExpression {
  return {
    type: 'CallExpression',
    callee: {
      type: 'MemberExpression',
      object,
      property: { type: 'Identifier', name },
      computed: false,
      optional: false,
    },
    arguments: args,
    optional: false,
  }
}

function factory(name: string, ...args: SchemaArgument[]): SchemaExpression {
  return call({ type: 'Identifier', name: 'z' }, name, ...args)
}

function expression(node: SchemaDefinition): SchemaExpression {
  const params =
    node.type === 'refine' ? options(node.error, node.path, node.abort) : options(node.error)
  switch (node.type) {
    case 'number':
      return factory(node.integer ? 'int' : 'number', ...params)
    case 'array':
      return factory('array', toESTree(node.element), ...params)
    case 'string':
    case 'boolean':
    case 'null':
      return factory(node.type, ...params)
    case 'literal':
      return factory('literal', json(node.value), ...params)
    case 'enum':
      return factory('enum', array(node.values.map(literal)), ...params)
    case 'object':
    case 'strictObject':
    case 'looseObject':
      return factory(node.type, object(node.properties, toESTree), ...params)
    case 'extend':
    case 'safeExtend':
      return call(toESTree(node.inner), node.type, object(node.properties, toESTree))
    case 'pick':
    case 'omit':
    case 'partial':
    case 'required':
      return call(toESTree(node.inner), node.type, ...(node.mask ? [json(node.mask)] : []))
    case 'strict':
    case 'strip':
    case 'loose':
      return call(toESTree(node.inner), node.type)
    case 'record':
      return factory(
        'record',
        node.key ? toESTree(node.key) : factory('string'),
        toESTree(node.value),
        ...params,
      )
    case 'tuple':
      return factory('tuple', array(node.items.map(toESTree)), ...params)
    case 'union':
      return factory('union', array(node.options.map(toESTree)), ...params)
    case 'discriminatedUnion':
      return factory(
        node.type,
        literal(node.discriminator),
        array(node.options.map(toESTree)),
        ...params,
      )
    case 'optional':
    case 'nullable':
      return call(toESTree(node.inner), node.type)
    case 'prefault':
    case 'default':
      return call(toESTree(node.inner), node.type, defaultValue(node.value))
    case 'refine':
      return call(toESTree(node.inner), 'refine', callbackAst(node.predicate), ...params)
  }
}

/** Emit a fresh tree from validated data, without copying any raw source spellings. */
export function toESTree(definition: SchemaDefinition): SchemaExpression {
  let schema = expression(definition)
  if ('checks' in definition && definition.checks)
    for (const check of definition.checks) {
      const args = options(check.error, undefined, check.abort)
      schema =
        'value' in check
          ? call(schema, check.op, scalar(check.value), ...args)
          : call(schema, check.op, ...args)
    }
  if (definition.meta !== undefined) schema = call(schema, 'meta', json(definition.meta))
  if (definition.description !== undefined)
    schema = call(schema, 'describe', literal(definition.description))
  return schema
}
