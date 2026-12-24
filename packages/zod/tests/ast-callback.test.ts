import { parseExpression } from 'pure-expr'
import { describe, expect, test, vi } from 'vitest'

import { readAst } from '../src/ast-input.js'
import { defaultSchemaLimits, SchemaError } from '../src/definition.js'

const limits = defaultSchemaLimits

describe('callback ESTree input', () => {
  test.each([
    'v => !v.closed && v.end >= v.start + v.offset',
    'x => typeof x === "string" ? x.length > 0 : (x ?? 0) < 5',
    'issue => `At least ${issue.minimum} items`',
    '() => ({ x: 0, labels: ["one"] })',
    'z.record(z.string(), z.int(), { error: issue => issue.code })',
  ])('copies only semantic fields of %s', (source) => {
    const original = parseExpression(source, { locations: true })
    const copied = readAst(original, limits)
    expect(copied).not.toHaveProperty('loc')
    expect(readAst(JSON.parse(JSON.stringify(copied)), limits)).toStrictEqual(copied)
    expect(copied).toStrictEqual(readAst(parseExpression(source), limits))
  })

  test('rebuilds literal template text without consulting raw source spellings', () => {
    const get = vi.fn(() => 'untrusted raw spelling')
    const cooked = '` " \\ ${ignored} \r\n\t\u0000\u2028\u2029'
    const value = Object.defineProperty({ cooked }, 'raw', { get })
    const template = readAst(
      {
        type: 'TemplateLiteral',
        quasis: [{ type: 'TemplateElement', tail: true, value }],
        expressions: [],
      },
      limits,
    )
    expect(get).not.toHaveBeenCalled()
    if (template.type !== 'TemplateLiteral') throw new Error('Expected template literal')
    const printed = '`' + template.quasis[0].value.raw + '`'
    expect(parseExpression(printed)).toMatchObject({
      type: 'TemplateLiteral',
      quasis: [{ value: { cooked } }],
      expressions: [],
    })
  })

  test('rejects accessors on parameters, expressions and template data without reading them', () => {
    const get = vi.fn()
    const arrow = parseExpression('issue => `count: ${issue.minimum + 1}`')
    if (arrow.type !== 'ArrowFunctionExpression' || arrow.body.type !== 'TemplateLiteral')
      throw new Error('Expected arrow returning a template')
    const { body, params } = arrow
    for (const [object, key] of [
      [arrow, 'async'],
      [params, '0'],
      [params[0], 'name'],
      [body.quasis[0], 'tail'],
      [body.quasis[0].value, 'cooked'],
      [body.expressions[0], 'operator'],
    ] as const) {
      const previous = Object.getOwnPropertyDescriptor(object, key)!
      Object.defineProperty(object, key, { get })
      expect(() => readAst(arrow, limits)).toThrow('accessor')
      Object.defineProperty(object, key, previous)
    }
    expect(get).not.toHaveBeenCalled()
  })

  test('rejects unsupported parameter lists, operators and callback bodies', () => {
    const arrow = parseExpression('value => value')
    for (const patch of [
      { async: true },
      { generator: true },
      { expression: false },
      { id: {} },
      { params: Array(1) },
      { params: [{ type: 'Literal', value: 0 }] },
      { body: { type: 'BlockStatement', body: [] } },
      { body: { ...parseExpression('a && b'), operator: '&' } },
      { body: { ...parseExpression('a + b'), operator: 'in' } },
      { body: { ...parseExpression('!a'), prefix: false } },
      { body: { ...parseExpression('a.b'), property: { type: 'Literal', value: 'b' } } },
    ])
      expect(() => readAst({ ...arrow, ...patch }, limits)).toThrow(SchemaError)
    for (const source of [
      '(a,b) => a',
      '({a}) => a',
      '(x = 1) => x',
      '(...xs) => xs',
      'x => x[name]',
    ]) {
      const ast = parseExpression(source)
      expect(() => readAst(ast, limits)).toThrow(SchemaError)
    }
  })

  test('validates template cardinality, tail positions and cooked values', () => {
    const tail = { type: 'TemplateElement', tail: true, value: { cooked: 'abc' } }
    const head = { ...tail, tail: false }
    for (const quasis of [[], [head], [head, tail], [{ ...tail, value: { cooked: null } }]]) {
      expect(() => readAst({ type: 'TemplateLiteral', quasis, expressions: [] }, limits)).toThrow(
        SchemaError,
      )
    }
    const template = {
      type: 'TemplateLiteral',
      quasis: [head, tail],
      expressions: [{ type: 'Literal', value: 1 }],
    }
    expect(() => readAst({ ...template, quasis: [tail, tail] }, limits)).toThrow(SchemaError)
    expect(() => readAst(template, { ...limits, maxDefinitionLength: 5 })).toThrow('maximum length')
  })

  test('charges each parameter, quasi and interpolation against tree limits', () => {
    const callback = parseExpression('x => `a${x}`')
    expect(() => readAst(callback, { ...limits, maxAstNodes: 6, maxAstDepth: 3 })).not.toThrow()
    expect(() => readAst(callback, { ...limits, maxAstNodes: 5 })).toThrow('AST node count')
    expect(() => readAst(callback, { ...limits, maxAstDepth: 2 })).toThrow('AST depth')
    Object.assign(callback, { body: callback })
    expect(() => readAst(callback, limits)).toThrow('AST depth')
  })
})
