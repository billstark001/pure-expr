import { describe, expect, test } from 'vitest'

import { compile, cookTemplate, evaluate, JSLexer, scanExpression } from '../src/index.js'

describe('literal decoding', () => {
  const text = '\udc01' + 'a中🙂'.repeat(512) + '\ud800'
  test.each([
    ['', ''],
    [text, text],
    ['\\t' + text + '\\n', '\t' + text + '\n'],
    [text + '\\x41\\u{1f642}' + text, text + 'A🙂' + text],
    ['abcdefgh\\nend\\\\', 'abcdefgh\nend\\'],
    ['abcdefg\\nend', 'abcdefg\nend'],
    ['ab\\n'.repeat(4) + text + '\\t', 'ab\n'.repeat(4) + text + '\t'],
    [text + '\\\r\n' + text, text + text],
    ['ab\\n'.repeat(1024), 'ab\n'.repeat(1024)],
  ])('preserves mixed UTF-16 and escape runs (#%#)', (raw, cooked) => {
    expect(cookTemplate(raw)).toBe(cooked)
    for (const quote of ['"', "'", '`']) {
      const source = quote + raw + quote
      expect(evaluate(source)).toBe(cooked)
      expect(compile(source).evaluate()).toBe(cooked)
    }
  })

  test('handles physical line endings and invalid escapes after a long run', () => {
    expect(cookTemplate(text + '\r\n' + text + '\r\\r')).toBe(text + '\n' + text + '\n\r')
    for (const suffix of ['\\', '\\u{110000}', '\\x', '\\01']) {
      expect(cookTemplate(text + suffix)).toBeNull()
    }
  })

  test('keeps spelling and offsets for small literals within a large host document', () => {
    const start = 256 * 1024
    const literal = '"line\\n' + text + '"'
    const source = 'x'.repeat(start) + '`' + text + '${' + literal + '}' + text + '`,'
    const [token] = new JSLexer(source, { start, raw: true }).tokenize()
    const quoteStart = start + text.length + 3
    expect(token.tmpl?.exprTokens[0][0]).toEqual({
      kind: 'string',
      value: literal,
      raw: literal,
      start: quoteStart,
      end: quoteStart + literal.length,
    })
    expect(token.tmpl?.quasis).toEqual([
      { raw: text, cooked: text },
      { raw: text, cooked: text },
    ])
    expect(scanExpression(source, { start, profile: 'interpolation' })).toMatchObject({
      start,
      end: source.length - 1,
      expression: {
        expressions: [{ type: 'Literal', raw: literal, value: 'line\n' + text }],
      },
    })
  })
})
