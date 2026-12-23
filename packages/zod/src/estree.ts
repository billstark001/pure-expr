import type {
  ArrayExpression,
  CallExpression,
  Identifier,
  Literal,
  MemberExpression,
  ObjectExpression,
  Property,
  UnaryExpression,
} from 'pure-expr'

import { exactLength, type SchemaDefinition } from './definition.js'

// Narrow the recursive pure-expr nodes to the subset understood by ESTree printers.
type ScalarLiteral = Extract<Literal, { value: string | number | boolean | null }>

interface NegativeNumber extends UnaryExpression {
  operator: '-'
  argument: ScalarLiteral
}

interface SchemaArray extends ArrayExpression {
  elements: (ScalarLiteral | SchemaExpression)[]
}

interface SchemaField extends Property {
  key: Identifier | ScalarLiteral
  value: SchemaExpression
  shorthand: false
  computed: false
}

interface SchemaObject extends ObjectExpression {
  properties: SchemaField[]
}

interface SchemaMember extends MemberExpression {
  object: Identifier | SchemaExpression
  property: Identifier
  computed: false
  optional: false
}

type SchemaArgument = ScalarLiteral | NegativeNumber | SchemaArray | SchemaObject | SchemaExpression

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

function bounds(schema: SchemaExpression, min?: number, max?: number): SchemaExpression {
  if (min !== undefined) schema = call(schema, 'min', scalar(min))
  if (max !== undefined) schema = call(schema, 'max', scalar(max))
  return schema
}

function expression(node: SchemaDefinition): SchemaExpression {
  switch (node.type) {
    case 'string':
    case 'array': {
      const schema =
        node.type === 'string' ? factory('string') : factory('array', toESTree(node.element))
      const length = exactLength(node)
      if (length !== undefined) return call(schema, 'length', scalar(length))
      return bounds(schema, node.minLength, node.maxLength)
    }
    case 'number': {
      let schema = factory('number')
      if (node.integer) schema = call(schema, 'int')
      schema = bounds(schema, node.min, node.max)
      return node.positive ? call(schema, 'positive') : schema
    }
    case 'boolean':
    case 'null':
      return factory(node.type)
    case 'literal':
      return factory('literal', scalar(node.value))
    case 'enum':
      return factory('enum', { type: 'ArrayExpression', elements: node.values.map(literal) })
    case 'object':
      return factory('strictObject', {
        type: 'ObjectExpression',
        properties: Object.entries(node.properties).map(([name, value]): SchemaField => ({
          type: 'Property',
          key: literal(name),
          value: toESTree(value),
          kind: 'init',
          method: false,
          shorthand: false,
          computed: false,
        })),
      })
    case 'record':
      return factory('record', factory('string'), toESTree(node.value))
    case 'tuple':
      return factory('tuple', { type: 'ArrayExpression', elements: node.items.map(toESTree) })
    case 'union':
    case 'discriminatedUnion': {
      const options: SchemaArray = { type: 'ArrayExpression', elements: node.options.map(toESTree) }
      return node.type === 'union'
        ? factory('union', options)
        : factory('discriminatedUnion', literal(node.discriminator), options)
    }
    case 'optional':
    case 'nullable':
      return call(toESTree(node.inner), node.type)
    case 'default':
      return call(toESTree(node.inner), 'default', scalar(node.value))
  }
}

/** Emit a fresh tree from validated data, without copying any raw source spellings. */
export function toESTree(definition: SchemaDefinition): SchemaExpression {
  const schema = expression(definition)
  return definition.description === undefined
    ? schema
    : call(schema, 'describe', literal(definition.description))
}
