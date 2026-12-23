import { describe, expect, test } from 'vitest'

import { parseExpression, scanExpression } from '../src/index.js'

describe('comma expressions', () => {
  test('flattens only a leading grouped sequence and preserves source ranges', () => {
    const source = '(a,b), c, (d,e)'
    const ast = parseExpression(source, { locations: true, maxAstNodes: 7, maxAstDepth: 3 })
    expect(ast).toMatchObject({
      type: 'SequenceExpression',
      expressions: [
        { name: 'a' },
        { name: 'b' },
        { name: 'c' },
        {
          type: 'SequenceExpression',
          expressions: [{ name: 'd' }, { name: 'e' }],
          loc: { start: { column: 11 }, end: { column: 14 } },
        },
      ],
      loc: { start: { column: 1 }, end: { column: 15 } },
    })
    expect(() => parseExpression(source, { maxAstNodes: 6 })).toThrow('maximum AST node count')
    expect(() => parseExpression(source, { maxAstDepth: 2 })).toThrow('maximum AST depth')
  })

  test.each(['a', '(a,b)', '(a,b), c, (d,e)'])(
    'rolls a trailing comma back to %s without creating a new sequence',
    (prefix) => {
      expect(scanExpression(prefix + ', ', { incomplete: 'rollback', locations: true })).toEqual({
        expression: parseExpression(prefix, { locations: true }),
        start: 0,
        end: prefix.length,
        next: prefix.length,
        stoppedBy: 'incomplete',
      })
    },
  )

  test('keeps long sequences flat and ordered', () => {
    const names = Array.from({ length: 2048 }, (_, i) => 'v' + i)
    const ast = parseExpression(names.join(','), { maxAstNodes: names.length + 1, maxAstDepth: 2 })
    expect(ast).toEqual({
      type: 'SequenceExpression',
      expressions: names.map((name) => ({ type: 'Identifier', name })),
    })
  })
})
