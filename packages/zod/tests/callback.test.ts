import { generate } from 'astring'
import { createBindingStore, parseExpression } from 'pure-expr'
import { describe, expect, test, vi } from 'vitest'
import { z } from 'zod'

import { readAst } from '../src/ast-input.js'
import { callbackAst, compileCallback, normalizeCallback } from '../src/callback.js'
import { createConstantReader } from '../src/constant.js'
import { defaultSchemaLimits, SchemaError } from '../src/definition.js'

const limits = { ...defaultSchemaLimits, maxCallbackSteps: 100, maxMessageLength: 256 }

function predicate(source: string) {
  const callback = normalizeCallback(parseExpression(source), 'refine')
  return compileCallback(callback, 'refine', limits)
}

describe('schema callback expressions', () => {
  test('captures only scalar constants, including static fields, before printing', () => {
    const config = { limit: -2, nested: { enabled: true } }
    const ast = parseExpression('n => CONFIG.nested.enabled && n >= CONFIG.limit && n < MAX')
    const callback = normalizeCallback(
      ast,
      'refine',
      createConstantReader(createBindingStore({ MAX: 10, CONFIG: config }), limits),
    )
    const validate = compileCallback(callback, 'refine', limits)
    config.limit = 0
    config.nested.enabled = false
    expect(validate(-2)).toBe(true)
    expect(validate(-3)).toBe(false)
    expect(validate(10)).toBe(false)
    const printed = generate(callbackAst(callback))
    expect(printed).not.toMatch(/CONFIG|MAX/)
    expect(normalizeCallback(parseExpression(printed), 'refine')).toStrictEqual(callback)
    expect(
      normalizeCallback(readAst(JSON.parse(JSON.stringify(callback)), limits), 'refine'),
    ).toStrictEqual(callback)
    expect(() =>
      normalizeCallback(parseExpression('v => v === CONFIG'), 'refine', () => config),
    ).toThrow(SchemaError)
  })

  test('uses field values and short circuiting', () => {
    const check = predicate('v => v.end === undefined || v.end >= v.start + 1')
    expect(check({ start: 3 })).toBe(true)
    expect(check({ start: 3, end: 3 })).toBe(false)
    expect(check({ start: 3, end: 4 })).toBe(true)
    const complex = predicate(
      "item => typeof item.title === 'string' && (item.title.length % 2 === 0 ? !item.hidden : false)",
    )
    expect(complex({ title: 'ab' })).toBe(true)
    expect(complex({ title: 'abc' })).toBe(false)
    expect(predicate('v => v.missing.x === 0')({})).toBe(false)
    expect(predicate('v => (v.count ?? 0) > 2')({ count: 3 })).toBe(true)
  })

  test('does not read inherited fields, execute getters or coerce containers', () => {
    const read = vi.fn(() => 1)
    const obj = Object.defineProperty({}, 'value', { get: read })
    expect(predicate('v => v.value === 1')(obj)).toBe(false)
    expect(predicate('v => v.value === 1')(Object.create({ value: 1 }))).toBe(false)
    expect(predicate('v => v.value + 0 === 1')({ value: { valueOf: read } })).toBe(false)
    expect(predicate('v => v.data === v.data')({ data: [] })).toBe(true)
    expect(() =>
      normalizeCallback(
        parseExpression('v => v > CONFIG.value'),
        'refine',
        createConstantReader(createBindingStore({ CONFIG: obj }), limits),
      ),
    ).toThrow(SchemaError)
    expect(read).not.toHaveBeenCalled()
  })

  test('matches Zod truthiness and preserves the original predicate body', () => {
    const callback = normalizeCallback(parseExpression('x => x.a && x.b'), 'refine')
    const text = generate(callbackAst(callback))
    expect(text).toBe('value => value.a && value.b')
    const restored = normalizeCallback(parseExpression(text), 'refine')
    expect(restored).toStrictEqual(callback)
    const validate = compileCallback(restored, 'refine', limits)
    const native = z.object({ a: z.boolean(), b: z.json() }).refine((x) => x.a && x.b)
    for (const b of [false, true, null, 0, -1, '', 'yes', [], {}]) {
      const value = { a: true, b }
      expect(validate(value)).toBe(native.safeParse(value).success)
    }
    expect(predicate('x => x + 1')(-1)).toBe(false)
    expect(predicate('x => x + 1')(0)).toBe(true)
  })

  test('permits callbacks without parameters and rejects accidental free references', () => {
    expect(predicate('() => true')(false)).toBe(true)
    expect(predicate('() => 0')(true)).toBe(false)
    expect(predicate("() => 'yes'")(null)).toBe(true)
    const constant = normalizeCallback(
      parseExpression('() => CONFIG.enabled'),
      'refine',
      createConstantReader(createBindingStore({ CONFIG: { enabled: true } }), limits),
    )
    expect(compileCallback(constant, 'refine', limits)(null)).toBe(true)
    const message = normalizeCallback(parseExpression("() => 'oops'"), 'error')
    expect(compileCallback(message, 'error', limits)({})).toBe('oops')
    expect(
      normalizeCallback(parseExpression(generate(callbackAst(message))), 'error'),
    ).toStrictEqual(message)
    expect(() => predicate('() => value')).toThrow(SchemaError)
    expect(() => normalizeCallback(parseExpression('() => issue.code'), 'error')).toThrow(
      SchemaError,
    )
  })

  test.each(['i => 42', 'i => 1 + 2', 'i => true', '() => null', '() => undefined'])(
    'uses the native fallback for non-string message %s',
    (source) => {
      const error = compileCallback(
        normalizeCallback(parseExpression(source), 'error'),
        'error',
        limits,
      )
      expect(error({})).toBeUndefined()
      expect(z.string({ error }).safeParse(1).error?.issues).toStrictEqual(
        z.string().safeParse(1).error?.issues,
      )
    },
  )

  test('rebuilds template raw text and parameter names for external ESTree printers', () => {
    const source = parseExpression('i => `at least ${i.minimum}`')
    if (source.type !== 'ArrowFunctionExpression' || source.body.type !== 'TemplateLiteral')
      throw new Error('Expected a template')
    Object.assign(source.body.quasis[0].value, {
      raw: '${f()}',
      cooked: 'line\r\n`${x}\\\u2028\u2029 ',
    })
    const callback = normalizeCallback(source, 'error')
    const emitted = callbackAst(callback)
    emitted.params[0].name = 'other'
    expect(callback.params[0].name).toBe('issue')
    const text = generate(callbackAst(callback))
    expect(text).not.toContain('f()')
    const restored = normalizeCallback(parseExpression(text), 'error')
    expect(restored).toStrictEqual(callback)
    expect(compileCallback(restored, 'error', limits)({ minimum: 5 })).toBe(
      'line\r\n`${x}\\\u2028\u2029 5',
    )
  })

  test('binds only diagnostic data and honors independent execution and result budgets', () => {
    const callback = normalizeCallback(
      parseExpression("i => i.inclusive ? 'min ' + i.minimum : i.code"),
      'error',
    )
    const error = compileCallback(callback, 'error', limits)
    expect(z.string().min(3, { error }).safeParse('x').error?.issues[0].message).toBe('min 3')
    expect(
      compileCallback(callback, 'error', { ...limits, maxCallbackSteps: 0 })({ code: 'abc' }),
    ).toBeUndefined()
    const short = compileCallback(callback, 'error', { ...limits, maxMessageLength: 3 })
    expect(short({ code: 'abc' })).toBe('abc')
    expect(short({ code: 'abcd' })).toBeUndefined()
    expect(short({ code: false })).toBeUndefined()
    const guard = normalizeCallback(parseExpression('x => x === 1'), 'refine')
    const enough = compileCallback(guard, 'refine', { ...limits, maxCallbackSteps: 3 })
    expect(enough(1)).toBe(true)
    expect(enough(1)).toBe(true)
    expect(compileCallback(guard, 'refine', { ...limits, maxCallbackSteps: 2 })(1)).toBe(false)
  })

  test('rejects async and mutating arrows even when supplied as ASTs', () => {
    const arrow = parseExpression('x => x')
    Object.assign(arrow, { async: true })
    expect(() => normalizeCallback(arrow, 'refine')).toThrow(SchemaError)
    const mutation = parseExpression('x => x.enabled = true', {
      allowAssignments: true,
      allowMemberWrites: true,
    })
    expect(() => normalizeCallback(mutation, 'refine')).toThrow(SchemaError)
  })

  test.each([
    '(a, b) => true',
    '({ x }) => x',
    '() => run()',
    'x => x()',
    'x => x.fn()',
    'x => y => y',
    'x => other > 0',
    'x => x[other]',
    'x => x.constructor',
    'x => x.__proto__',
    'x => x.toString',
    'x => x?.ok',
    'x => x in x',
    'x => x instanceof Object',
    'x => (x, true)',
  ])('rejects unsupported predicate %s', (source) => {
    expect(() => normalizeCallback(parseExpression(source), 'refine')).toThrow(SchemaError)
  })

  test.each([
    'i => i',
    "i => '' + i",
    'i => i.input',
    'i => i.inst',
    'i => i.path',
    'i => i.code.length',
    'i => i.code.toString()',
    'i => i["code"]',
  ])('rejects invalid diagnostic callback %s', (source) => {
    expect(() => normalizeCallback(parseExpression(source), 'error')).toThrow(SchemaError)
  })
})
