import { cookTemplate } from '../lexer/template.js'
import type { JSToken } from '../lexer/types.js'
import { JSParseError } from './errors.js'
import type { ExpressionNode } from './node-types.js'

export function parseStringValue(token: JSToken, src: string): string {
  const value = cookTemplate(token.value.slice(1, -1))
  if (value === null)
    throw new JSParseError('Invalid escape sequence in string literal', token, src)
  return value
}

export function isIdentifierNameToken(token: JSToken): boolean {
  return (
    token.kind === 'identifier' ||
    token.kind === 'boolean' ||
    token.kind === 'null' ||
    token.kind === 'undefined'
  )
}

export function propertyKeyFromToken(token: JSToken, src: string): ExpressionNode {
  const offsets = { start: token.start, end: token.end }
  if (token.kind === 'string') {
    return { type: 'Literal', value: parseStringValue(token, src), raw: token.value, ...offsets }
  }
  if (token.kind === 'number') {
    return {
      type: 'Literal',
      value: Number(token.value.replace(/_/g, '')),
      raw: token.value,
      ...offsets,
    }
  }
  if (token.kind === 'bigint') {
    const rawValue = token.value.replace(/_/g, '').slice(0, -1)
    const value = BigInt(rawValue)
    return { type: 'Literal', value, bigint: value.toString(), raw: token.value, ...offsets }
  }
  if (!isIdentifierNameToken(token)) {
    throw new JSParseError('Expected a property name', token, src)
  }
  return { type: 'Identifier', name: token.value, ...offsets }
}
