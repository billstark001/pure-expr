import { isBinaryKeywordOperator, isUnaryKeywordOperator } from '../operators.js'
import {
  CC_BACKSLASH,
  CC_BACKTICK,
  CC_CR,
  CC_DOLLAR,
  CC_DOT,
  CC_DOUBLE_QUOTE,
  CC_LEFT_BRACE,
  CC_LEFT_BRACKET,
  CC_LF,
  CC_RIGHT_BRACE,
  CC_RIGHT_BRACKET,
  CC_SINGLE_QUOTE,
  CC_SLASH,
  isDecimalDigitCode,
  isIdentifierPartCode,
  isIdentifierStartCode,
  isLineTerminatorCode,
  isRegexFlagCode,
} from './char-codes.js'
import { compileNumberPolicy, isBigIntLiteral, type NumberPolicy, scanNumber } from './number.js'
import { scanOperatorLength } from './operators.js'
import { cookTemplate } from './template.js'
import { skipTrivia } from './trivia.js'
import {
  type JSLexerOptions,
  JSLexError,
  type JSLexerRule,
  type JSToken,
  type JSTokenKind,
  MAX_PARSE_NESTING,
  type TemplateQuasi,
} from './types.js'

const EMPTY_RULES: readonly JSLexerRule[] = []

// Both callers have checked the first character with isIdentifierStartCode.
function identifierEnd(source: string, start: number): number {
  let end = start + 1
  while (end < source.length && isIdentifierPartCode(source.charCodeAt(end))) end++
  return end
}

/** Whether the default lexer accepts the entire spelling as an IdentifierName. */
export function isIdentifierName(name: string): boolean {
  return (
    typeof name === 'string' &&
    isIdentifierStartCode(name.charCodeAt(0)) &&
    identifierEnd(name, 0) === name.length
  )
}

/** Classify a name after checking its identifier characters. */
export function identifierKind(name: string): JSTokenKind {
  if (name === 'true' || name === 'false') return 'boolean'
  if (name === 'null') return 'null'
  if (name === 'undefined') return 'undefined'
  return 'identifier'
}

function literalSlice(source: string, start: number, end: number): string {
  const text = source.slice(start, end)
  // Cooked literals can now reuse their spelling. Joining two nonempty parts
  // keeps a small value from pinning a large host document on V8.
  if (source.length >= 64 * 1024 && text.length >= 2 && text.length * 16 < source.length) {
    return [text[0], text.slice(1)].join('')
  }
  return text
}

export class JSLexer {
  private pos = 0
  private templateDepth = 0
  private readonly tokens: JSToken[] = []
  private readonly includeRaw: boolean
  private readonly rules: readonly JSLexerRule[]
  private readonly numberPolicy: NumberPolicy

  constructor(
    private readonly src: string,
    options: Readonly<JSLexerOptions> = {},
  ) {
    const start = options.start ?? 0
    if (!Number.isInteger(start) || start < 0 || start > src.length) {
      throw new RangeError('Lexer start must be an integer within the source range')
    }
    this.pos = start
    this.includeRaw = options.raw ?? false
    this.rules = options.rules ?? EMPTY_RULES
    this.numberPolicy = compileNumberPolicy(options.numbers)
  }

  get position(): number {
    return this.pos
  }

  tokenize(): JSToken[] {
    const start = this.tokens.length
    while (this.pos < this.src.length) {
      this.pos = skipTrivia(this.src, this.pos)
      if (this.pos >= this.src.length) break
      this.tokens.push(this.lexToken(this.tokens))
    }
    return start === 0 ? this.tokens : this.tokens.slice(start)
  }

  /** Read one token, preserving lexical context for subsequent calls. */
  nextToken(): JSToken | undefined {
    this.pos = skipTrivia(this.src, this.pos)
    if (this.pos >= this.src.length) return undefined
    const token = this.lexToken(this.tokens)
    this.tokens.push(token)
    return token
  }

  private lexToken(prev: JSToken[]): JSToken {
    const rules = this.rules
    for (let index = 0; index < rules.length; index++) {
      const rule = rules[index]
      if (rule.match.call(this, this.src, this.pos, prev)) {
        return this.commitRuleToken(rule.advance.call(this, this.src, this.pos, prev), this.pos)
      }
    }

    const code = this.src.charCodeAt(this.pos)
    if (code === CC_BACKTICK) {
      if (this.templateDepth >= MAX_PARSE_NESTING) {
        throw new JSLexError(
          `Maximum template nesting (${MAX_PARSE_NESTING}) exceeded`,
          this.pos,
          this.src,
        )
      }
      this.templateDepth++
      try {
        return this.lexTemplate()
      } finally {
        this.templateDepth--
      }
    }
    if (code === CC_SLASH && !canEndExpression(prev)) return this.lexRegex()
    if (
      isDecimalDigitCode(code) ||
      (code === CC_DOT && isDecimalDigitCode(this.src.charCodeAt(this.pos + 1)))
    ) {
      return this.lexNumber()
    }
    if (code === CC_DOUBLE_QUOTE || code === CC_SINGLE_QUOTE) return this.lexString()
    if (isIdentifierStartCode(code)) return this.lexIdent()
    return this.lexOp()
  }

  private commitRuleToken(token: JSToken, start: number): JSToken {
    if (
      token.start !== start ||
      !Number.isInteger(token.end) ||
      token.end <= start ||
      token.end > this.src.length ||
      typeof token.value !== 'string'
    ) {
      throw new TypeError('Lexer rule returned an invalid token range or value')
    }

    this.pos = token.end
    const sourceRaw = this.src.slice(token.start, token.end)

    if (this.includeRaw) {
      if (token.raw === sourceRaw) return token
      return { ...token, raw: sourceRaw }
    }

    if (token.raw === undefined) return token
    const { raw: _raw, ...withoutRaw } = token
    return withoutRaw
  }

  private lexNumber(): JSToken {
    const start = this.pos
    const value = scanNumber(this.src, start, this.numberPolicy)
    this.pos += value.length
    return this.makeToken(isBigIntLiteral(value) ? 'bigint' : 'number', value, start, this.pos)
  }

  private lexString(): JSToken {
    const start = this.pos
    const quote = this.src.charCodeAt(this.pos++)

    while (this.pos < this.src.length) {
      const code = this.src.charCodeAt(this.pos++)
      if (code === quote) {
        const value = literalSlice(this.src, start, this.pos)
        return this.makeToken('string', value, start, this.pos)
      }

      // Quoted strings permit literal U+2028 and U+2029.
      if (code === CC_CR || code === CC_LF) {
        throw new JSLexError('Unterminated string literal', start, this.src, 'unterminated')
      }

      if (code !== CC_BACKSLASH) continue
      if (this.pos >= this.src.length) break

      const escaped = this.src.charCodeAt(this.pos)
      if (escaped === CC_CR && this.src.charCodeAt(this.pos + 1) === CC_LF) {
        this.pos += 2
      } else {
        this.pos++
      }
    }

    throw new JSLexError('Unterminated string literal', start, this.src, 'unterminated')
  }

  private lexIdent(): JSToken {
    const start = this.pos
    this.pos = identifierEnd(this.src, start)
    const value = this.src.slice(start, this.pos)
    return this.makeToken(identifierKind(value), value, start, this.pos)
  }

  private lexRegex(): JSToken {
    const start = this.pos++
    let inClass = false

    while (this.pos < this.src.length) {
      const code = this.src.charCodeAt(this.pos++)
      if (code === CC_BACKSLASH) {
        if (this.pos >= this.src.length || isLineTerminatorCode(this.src.charCodeAt(this.pos))) {
          throw new JSLexError('Unterminated regex literal', start, this.src, 'unterminated')
        }
        this.pos++
        continue
      }

      if (code === CC_LEFT_BRACKET) {
        inClass = true
        continue
      }
      if (code === CC_RIGHT_BRACKET) {
        inClass = false
        continue
      }
      if (code === CC_SLASH && !inClass) {
        while (this.pos < this.src.length && isRegexFlagCode(this.src.charCodeAt(this.pos))) {
          this.pos++
        }
        const value = this.src.slice(start, this.pos)
        return this.makeToken('regex', value, start, this.pos)
      }
      if (isLineTerminatorCode(code)) {
        throw new JSLexError('Unterminated regex literal', start, this.src, 'unterminated')
      }
    }

    throw new JSLexError('Unterminated regex literal', start, this.src, 'unterminated')
  }

  private lexTemplate(): JSToken {
    const start = this.pos++
    const quasis: TemplateQuasi[] = []
    const quasiRanges: Array<{ start: number; end: number }> = []
    const exprTokens: JSToken[][] = []
    let quasiStart = this.pos

    while (this.pos < this.src.length) {
      const code = this.src.charCodeAt(this.pos)
      if (code === CC_BACKSLASH) {
        this.pos += 2
        continue
      }

      if (code === CC_BACKTICK) {
        const raw = literalSlice(this.src, quasiStart, this.pos)
        quasiRanges.push({ start: quasiStart, end: this.pos })
        this.pos++
        quasis.push({ raw, cooked: cookTemplate(raw) })
        const value = this.src.slice(start, this.pos)
        return this.makeToken('template', value, start, this.pos, {
          quasis,
          quasiRanges,
          exprTokens,
        })
      }

      if (code === CC_DOLLAR && this.src.charCodeAt(this.pos + 1) === CC_LEFT_BRACE) {
        const raw = literalSlice(this.src, quasiStart, this.pos)
        quasiRanges.push({ start: quasiStart, end: this.pos })
        quasis.push({ raw, cooked: cookTemplate(raw) })
        this.pos += 2
        exprTokens.push(this.lexTemplateExpr())
        quasiStart = this.pos
        continue
      }

      this.pos++
    }

    throw new JSLexError('Unterminated template literal', start, this.src, 'unterminated')
  }

  private lexTemplateExpr(): JSToken[] {
    const tokens: JSToken[] = []
    let depth = 0

    while (this.pos < this.src.length) {
      this.pos = skipTrivia(this.src, this.pos)
      if (this.pos >= this.src.length) break

      if (this.src.charCodeAt(this.pos) === CC_RIGHT_BRACE && depth === 0) {
        this.pos++
        return tokens
      }

      const token = this.lexToken(tokens)
      if (token.kind === 'op' && token.value.length === 1) {
        const code = token.value.charCodeAt(0)
        if (code === CC_LEFT_BRACE) depth++
        else if (code === CC_RIGHT_BRACE && depth > 0) depth--
      }
      tokens.push(token)
    }

    throw new JSLexError('Unterminated template expression', this.pos, this.src, 'unterminated')
  }

  private lexOp(): JSToken {
    const start = this.pos
    const length = scanOperatorLength(this.src, start)
    if (length === 0) {
      throw new JSLexError(
        `Unexpected character '${this.src[this.pos]}'`,
        this.pos,
        this.src,
        'unexpected-character',
      )
    }

    this.pos += length
    const value = this.src.slice(start, this.pos)
    return this.makeToken('op', value, start, this.pos)
  }

  private makeToken(
    kind: JSTokenKind,
    value: string,
    start: number,
    end: number,
    tmpl?: JSToken['tmpl'],
  ): JSToken {
    const token: JSToken = tmpl ? { kind, value, start, end, tmpl } : { kind, value, start, end }
    if (this.includeRaw) token.raw = value
    return token
  }
}

/** Whether a slash after this token sequence would be division. */
export function canEndExpression(tokens: readonly JSToken[]): boolean {
  let inverted = false
  for (let index = tokens.length - 1; index >= 0; index--) {
    const { kind, value } = tokens[index]
    if (kind === 'identifier') {
      const before = tokens[index - 1]
      if (before?.kind === 'op' && (before.value === '.' || before.value === '?.')) {
        return !inverted
      }
      if (value !== 'of') return !isRegexContextKeyword(value) !== inverted
    } else if (kind === 'op') {
      // Prefix updates still expect an operand. Postfix updates still end one.
      if (value === '++' || value === '--') continue
      if (value !== '%') return (value === ')' || value === ']' || value === '}') !== inverted
    } else {
      return !inverted
    }

    // Both % and contextual "of" stand for an operand in prefix position,
    // and separate operands in infix position. Walk back through runs of them.
    inverted = !inverted
  }
  return inverted
}

function isRegexContextKeyword(value: string): boolean {
  switch (value) {
    case 'return':
    case 'throw':
    case 'case':
    case 'else':
    case 'new':
    case 'delete':
    case 'await':
      return true
    default:
      return isBinaryKeywordOperator(value) || isUnaryKeywordOperator(value)
  }
}
