import type { JSToken } from '../lexer/types.js'
import { JSIncompleteParseError, JSParseError } from './errors.js'
import type { ExpressionNode, TemplateLiteral } from './node-types.js'

export function buildTemplateAstNode(
  tok: JSToken,
  tagged: boolean,
  src: string,
  parseExpressionTokens: (exprTokens: JSToken[]) => ExpressionNode,
): TemplateLiteral {
  const data = tok.tmpl!
  if (!tagged && data.quasis.some((quasi) => quasi.cooked === null)) {
    throw new JSParseError('Invalid escape sequence in template literal', tok, src)
  }

  const expressions = data.exprTokens.map((exprTokens, index) => {
    try {
      return parseExpressionTokens(exprTokens)
    } catch (error) {
      // A template token already includes the closing brace. Appending more
      // source cannot complete a malformed substitution.
      if (error instanceof JSParseError && !(error instanceof JSIncompleteParseError)) throw error
      throw new JSParseError(
        `Error in template expression #${index + 1}: ${(error as Error).message}`,
        tok,
        src,
      )
    }
  })

  return {
    type: 'TemplateLiteral',
    quasis: data.quasis.map((quasi, index) => {
      const range = data.quasiRanges?.[index] ?? { start: tok.start, end: tok.end }
      return {
        type: 'TemplateElement',
        tail: index === data.quasis.length - 1,
        // The lexer preserves source spelling. ECMAScript template raw values normalize CR and CRLF.
        value: { raw: quasi.raw.replace(/\r\n?/g, '\n'), cooked: quasi.cooked },
        start: range.start,
        end: range.end,
      }
    }),
    expressions,
    start: tok.start,
    end: tok.end,
  }
}
