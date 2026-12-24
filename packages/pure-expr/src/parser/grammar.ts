import { identifierKind, isIdentifierName } from '../lexer/lexer.js'

// IdentifierName admits these spellings as explicit property names. A
// shorthand property also needs a valid identifier reference. Literal
// keywords (true, false, null) have separate token kinds.
export const RESERVED_IDENTIFIERS = new Set([
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'let',
  'new',
  'return',
  'super',
  'switch',
  'this',
  'throw',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
])

// The parser already has an identifier token, so it can skip re-scanning its spelling.
export function isReservedBindingName(name: string): boolean {
  return name === 'arguments' || RESERVED_IDENTIFIERS.has(name)
}

/** Whether the spelling is a single identifier accepted by parseBindingPattern. */
export function isBindingIdentifier(name: string): boolean {
  return (
    isIdentifierName(name) && identifierKind(name) === 'identifier' && !isReservedBindingName(name)
  )
}
