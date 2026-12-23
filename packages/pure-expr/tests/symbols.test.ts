import { describe, expect, test } from 'vitest'

import { allowAllCalls, compile, type EvalOptions, evaluate } from '../src/index.js'

describe.each(['evaluate', 'compile'])('%s symbol conversions', (entry) => {
  const key = Symbol('id')
  function run(source: string, context: object, options: EvalOptions = {}) {
    return entry === 'evaluate'
      ? evaluate(source, context, options)
      : compile(source, options).evaluate(context)
  }

  test('distinguishes symbol properties from strings and passes the key to the policy', () => {
    const obj = { [key]: 7, 'Symbol(id)': 13 }
    const seen: (string | symbol)[] = []
    const result = run(
      'obj[key]++, obj?.[key]',
      { obj, key },
      {
        writes: 'commit',
        allowMemberWrites: true,
        propertyAccess({ target, key }) {
          seen.push(key)
          return Reflect.get(target as object, key)
        },
      },
    )
    expect(result).toBe(8)
    expect(seen).toEqual([key, key])
    expect(obj).toEqual({ [key]: 8, 'Symbol(id)': 13 })
    expect(run('({ [key]: 3 })', { key })).toEqual({ [key]: 3 })
  })

  test.each(['default', 'performance'] as const)(
    '%s destructuring excludes the original symbol only',
    (functionMode) => {
      const other = Symbol('id')
      const obj = { [key]: 7, [other]: 42, 'Symbol(id)': 13 }
      expect(
        run('(({[key]: value, ...r}) => [value, r])(obj)', { obj, key }, { functionMode }),
      ).toEqual([7, { [other]: 42, 'Symbol(id)': 13 }])
    },
  )

  test('coerces boxed and custom keys with the string hint before checking access', () => {
    const hints: string[] = []
    const obj = { [key]: 7 }
    const custom = {
      [Symbol.toPrimitive](hint: string) {
        hints.push(hint)
        return key
      },
    }
    expect(
      run('obj[custom] += 1', { obj, custom }, { writes: 'commit', allowMemberWrites: true }),
    ).toBe(8)
    expect(hints).toEqual(['string'])
    expect(run('obj[boxed]', { obj, boxed: Object(key) })).toBe(8)
    const blocked = { [Symbol.toPrimitive]: () => 'constructor' }
    expect(() => run('obj[blocked]', { obj, blocked })).toThrow('not permitted')
  })

  test('string interpolation rejects a symbol but a tag receives the original value', () => {
    expect(() => run('`val=${key}`', { key })).toThrow(TypeError)
    const tag = (_: TemplateStringsArray, value: unknown) => value
    expect(run('tag`val=${key}`', { key, tag }, { isCallableAllowed: allowAllCalls })).toBe(key)
  })
})
