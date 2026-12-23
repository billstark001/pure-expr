import { isIdentifierStartCode } from '../lexer/char-codes.js'
import { canEndExpression, JSLexer } from '../lexer/lexer.js'
import { JSLexError, type JSToken } from '../lexer/types.js'
import { JSParseError, type JSParserOptions } from './errors.js'
import { JSExpressionParser } from './parser.js'
import { canIndexSource, scanDocument } from './scan-cache.js'

export type JSScanProfile = 'expression' | 'interpolation'
export type JSIncompleteBehavior = 'error' | 'rollback'
export type JSScanStopReason = 'boundary' | 'end' | 'incomplete' | 'syntax'

export interface JSScanBoundaryContext {
  readonly source: string
  readonly start: number
  readonly token: JSToken
  readonly previousToken?: JSToken
  readonly depth: number
}

export type JSScanBoundary = (context: JSScanBoundaryContext) => boolean

export interface JSScanOptions extends JSParserOptions {
  /** Absolute UTF-16 offset where scanning begins. Defaults to zero. */
  start?: number
  /** Host-language boundary defaults. `interpolation` treats sentence punctuation specially. */
  profile?: JSScanProfile
  /** Behavior when a valid expression is followed by an unfinished continuation. */
  incomplete?: JSIncompleteBehavior
  /** Additional token boundary predicate. It is called before the token is accepted. */
  boundary?: JSScanBoundary
}

export interface CollectedScanTokens {
  tokens: JSToken[]
  boundaryOffset: number
  boundaryToken?: JSToken
  stoppedAtBoundary: boolean
}

export interface CollectScanTokenOptions extends JSScanOptions {
  /** Whether an unknown host character ends the scan or remains a lexer error. */
  unexpectedCharacter?: 'boundary' | 'error'
}

// A cursor into an already validated scan window avoids copying the remaining
// tokens at every start. Length-limited scans always collect their own window.
class WindowParser extends JSExpressionParser {
  constructor(tokens: JSToken[], options: JSScanOptions, source: string, index: number) {
    super(tokens, options, source)
    this.pos = index
  }
}

// Only high-level scans own their tokens. The embedded token collector and
// custom boundaries always see fresh objects and the full scan window.
export function scanPrefix<T>(
  source: string,
  options: JSScanOptions,
  parse: (parser: JSExpressionParser, incomplete?: JSIncompleteBehavior) => T,
) {
  const document =
    canIndexSource(source) && canReuseWindow(options) ? scanDocument(source) : undefined
  if (!document) {
    const collected = collectScanTokens(source, options)
    const parser = new JSExpressionParser(collected.tokens, options, source)
    const parsed = parse(parser, options.incomplete)
    return { collected, parsed, start: collected.tokens[0].start }
  }

  const start = options.start ?? 0
  const profile = options.profile ?? 'expression'
  const window = document.window
  if (window?.profile === profile) {
    const index = window.restarts.get(start)
    if (index !== undefined) {
      const { collected } = window
      const parser = new WindowParser(collected.tokens, options, source, index)
      // A JSParseError can expose a mutable token. Restore the window only on success.
      document.window = undefined
      const parsed = parse(parser, options.incomplete)
      document.window = window
      return { collected, parsed, start }
    }
  }

  const collected = collectScanTokens(document.source, { start, profile })
  const parser = new JSExpressionParser(collected.tokens, options, source)
  const parsed = parse(parser, options.incomplete)
  if (collected.tokens.length >= 16 && collected.tokens.length <= 8192) {
    document.window = { profile, collected, restarts: restartOffsets(collected.tokens) }
  }
  return { collected, parsed, start: collected.tokens[0].start }
}

function canReuseWindow(options: JSScanOptions): boolean {
  if ('maxSourceLength' in options || 'unexpectedCharacter' in options) return false
  if (!('boundary' in options)) return true
  // A boundary getter may be stateful. Leave its timing to collectScanTokens.
  const descriptor = Object.getOwnPropertyDescriptor(options, 'boundary')
  return !!descriptor && 'value' in descriptor && descriptor.value === undefined
}

function restartOffsets(tokens: JSToken[]): Map<number, number> {
  const restarts = new Map<number, number>()
  const delimiters: string[] = []
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    // At a top-level identifier the lexer forgets preceding slash and
    // interpolation context, except for contextual "of" and member names.
    if (
      delimiters.length === 0 &&
      token.kind === 'identifier' &&
      token.value !== 'of' &&
      tokens[index - 1]?.value !== '.' &&
      tokens[index - 1]?.value !== '?.'
    ) {
      restarts.set(token.start, index)
    }
    updateDelimiters(token, delimiters)
  }
  return restarts
}

export function collectScanTokens(
  source: string,
  options: Readonly<CollectScanTokenOptions>,
): CollectedScanTokens {
  const start = options.start ?? 0
  const profile = options.profile ?? 'expression'
  const lexer = new JSLexer(source, { start })
  const tokens: JSToken[] = []
  const delimiters: string[] = []

  for (;;) {
    let token: JSToken | undefined
    try {
      token = lexer.nextToken()
    } catch (error) {
      if (
        error instanceof JSLexError &&
        error.code === 'unexpected-character' &&
        options.unexpectedCharacter !== 'error' &&
        tokens.length > 0
      ) {
        return { tokens, boundaryOffset: error.pos, stoppedAtBoundary: true }
      }
      throw error
    }

    if (!token) {
      return { tokens, boundaryOffset: lexer.position, stoppedAtBoundary: false }
    }

    const context: JSScanBoundaryContext = {
      source,
      start,
      token,
      previousToken: tokens[tokens.length - 1],
      depth: delimiters.length,
    }

    if (isStructuralBoundary(token, delimiters)) {
      return {
        tokens,
        boundaryOffset: token.start,
        boundaryToken: token,
        stoppedAtBoundary: true,
      }
    }

    if (
      tokens.length > 0 &&
      (isProfileBoundary(profile, context, tokens) || options.boundary?.(context) === true)
    ) {
      return {
        tokens,
        boundaryOffset: token.start,
        boundaryToken: token,
        stoppedAtBoundary: true,
      }
    }

    if (options.maxSourceLength !== undefined && token.end - start > options.maxSourceLength) {
      throw new JSParseError(
        `Expression exceeds maximum source length (${options.maxSourceLength})`,
      )
    }

    tokens.push(token)
    updateDelimiters(token, delimiters)
  }
}

function isStructuralBoundary(token: JSToken, delimiters: readonly string[]): boolean {
  return (
    delimiters.length === 0 &&
    token.kind === 'op' &&
    (token.value === ')' || token.value === ']' || token.value === '}')
  )
}

function isProfileBoundary(
  profile: JSScanProfile,
  context: JSScanBoundaryContext,
  tokens: readonly JSToken[],
): boolean {
  if (profile !== 'interpolation' || context.depth !== 0 || context.token.kind !== 'op') {
    return false
  }

  const { source, token } = context
  if (token.value === ',' || token.value === ';') return true
  if (token.value === '!') return canEndExpression(tokens)
  if (token.value !== '.') return false

  // Member access in this lexer requires an immediately following ASCII identifier.
  const code = source.charCodeAt(token.end)
  return !isIdentifierStartCode(code)
}

function updateDelimiters(token: JSToken, delimiters: string[]): void {
  if (token.kind !== 'op') return
  if (token.value === '(' || token.value === '[' || token.value === '{') {
    delimiters.push(token.value)
    return
  }

  const expected =
    token.value === ')' ? '(' : token.value === ']' ? '[' : token.value === '}' ? '{' : ''
  if (expected && delimiters[delimiters.length - 1] === expected) delimiters.pop()
}
