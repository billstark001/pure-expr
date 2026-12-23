import { describe, expect, test } from 'vitest'

import { collectScanTokens } from '../src/embedded.js'
import {
  JSLexError,
  JSParseError,
  type JSScanOptions,
  scanBindingPattern,
  scanExpression,
} from '../src/index.js'

const head = '$first\r\n' + '$other\n'.repeat(40)

describe('repeated scans in a host document', () => {
  test.each([
    '$user?.items[0].name other',
    '$x + /a/.test(y) other',
    '$item => `v=${$item}` next',
    'x + y *',
    '$x! sentence',
    '$item, more',
    '$x // trailing comment',
    '  $x next',
    '$x + 1 @',
  ])('matches a fresh scan of %s in both profiles', (tail) => {
    const source = head + tail
    for (const profile of ['expression', 'interpolation'] as const) {
      scanExpression(source, { profile })
      const options = {
        start: head.length,
        profile,
        incomplete: 'rollback',
        locations: true,
      } as const
      const fresh = scanExpression(source, { ...options, boundary: () => false })
      expect(scanExpression(source, options)).toEqual(fresh)
      expect(scanExpression(source, options)).toEqual(fresh)
    }
  })

  test('uses fresh parser options, origins and result objects for each scan', () => {
    const source = head + '$x = 1 other'
    scanExpression(source)
    const options = { start: head.length, allowAssignments: true }
    const first = scanExpression(source, { ...options, locations: true })
    expect(first.expression.loc?.start).toEqual({ line: 42, column: 0 })
    if (first.expression.type !== 'AssignmentExpression') throw new Error('Expected assignment')
    first.expression.operator = '+='
    expect(
      scanExpression(source, {
        ...options,
        locations: { startLine: 10, startColumn: 7, source: 'two' },
      }).expression,
    ).toMatchObject({
      operator: '=',
      loc: { source: 'two', start: { line: 51, column: 0 } },
    })
    expect(scanBindingPattern(source, options)).toMatchObject({
      pattern: { type: 'AssignmentPattern' },
      start: head.length,
      end: head.length + 6,
    })
    expect(() => scanExpression(source, { ...options, maxAstNodes: 1 })).toThrow('AST node count')
    expect(() => scanExpression(source, { start: head.length })).toThrow('read-only')
  })

  test('never reuses nested tokens or restarts in an incompatible slash context', () => {
    const nested = head + 'f($x, y) tail'
    scanExpression(nested, { profile: 'interpolation' })
    expect(
      scanExpression(nested, { start: head.length + 2, profile: 'interpolation' }),
    ).toMatchObject({ next: head.length + 4, stoppedBy: 'boundary' })
    const member = head + 'obj.typeof / 2'
    scanExpression(member)
    expect(() => scanExpression(member, { start: head.length + 4 })).toThrow(JSLexError)
    const of = head + 'item of /abc/'
    scanExpression(of)
    expect(() => scanExpression(of, { start: head.length + 5 })).toThrow(JSParseError)
  })

  test('does not reuse tokens exposed through errors, callbacks or the embedded API', () => {
    const source = head + '$x = 1'
    const options = { start: head.length }
    scanExpression(source)
    try {
      scanExpression(source, options)
      expect.fail('assignment must be rejected')
    } catch (error) {
      if (!(error instanceof JSParseError) || !error.token) throw error
      error.token.value = '+'
    }
    scanExpression(source)
    const tokens = collectScanTokens(source, options).tokens
    tokens[0].value = 'mutated'
    scanExpression(source, {
      ...options,
      boundary({ token }) {
        token.value = 'mutated'
        return true
      },
    })
    expect(scanExpression(source, { ...options, allowAssignments: true }).expression).toMatchObject(
      { type: 'AssignmentExpression', left: { name: '$x' }, operator: '=' },
    )
  })

  test('preserves full-window lexical errors, length limits and callback timing', () => {
    const source = head + '$x tail end @'
    const start = head.length
    scanExpression(source)
    const strict = { start, unexpectedCharacter: 'error' } as const
    expect(() => scanExpression(source, strict)).toThrow(JSLexError)
    expect(() => scanExpression(source, { start, maxSourceLength: 2 })).toThrow('source length')
    const seen: string[] = []
    scanExpression(source, {
      start,
      boundary({ token }) {
        seen.push(token.value)
        return false
      },
    })
    expect(seen).toEqual(['tail', 'end'])
    let reads = 0
    const options: JSScanOptions = {
      start,
      get boundary() {
        reads++
        return () => true
      },
    }
    expect(scanExpression(source, options).stoppedBy).toBe('boundary')
    expect(reads).toBe(1)
    expect(() => scanExpression(head + '$x tail "unterminated')).toThrow(JSLexError)
  })

  test('distinguishes equal-length documents, origins and line terminators', () => {
    const sources = ['\r\n', '\n ', '\u2028 ', '\u2029 ', '  '].map(
      (line) => 'a' + line + '$x ' + head,
    )
    for (const source of [...sources, ...sources.reverse()]) {
      scanExpression(source, { locations: true })
      const result = scanExpression(source, {
        start: 3,
        locations: { startLine: 9, startColumn: 5 },
      })
      const location =
        source[1] === ' '
          ? { line: 9, column: 8 }
          : { line: 10, column: source[1] === '\r' ? 0 : 1 }
      expect(result.expression.loc?.start).toEqual(location)
    }
  })
})
