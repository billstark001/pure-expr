import { describe, expect, test } from 'vitest'

import { compile, type EvalOptions, evaluate } from '../src/index.js'

describe.each(['evaluate', 'compile'])('%s grouped optional chains', (entry) => {
  function run(source: string, context: object = {}, options: EvalOptions = {}) {
    return entry === 'evaluate'
      ? evaluate(source, context, options)
      : compile(source, options).evaluate(context)
  }

  test('preserves built-in method receivers under the default call policy', () => {
    expect(run("('abc'?.slice)(1)")).toBe('bc')
    expect(run("('abc'?.slice)?.(1)")).toBe('bc')
    expect(run('((obj?.items.at))(-1)', { obj: { items: [1, 2] } })).toBe(2)
    expect(
      run(
        '((obj) => (obj?.items.at)?.(-1))(obj)',
        { obj: { items: [1, 2] } },
        {
          functionMode: 'performance',
        },
      ),
    ).toBe(2)
  })

  test.each(['(obj?.child[key])()', '(obj?.child[key])?.()', '(obj?.child[key])`tag`'])(
    'reads the receiver, key and method only once and checks the original callable in %s',
    (source) => {
      const events: string[] = []
      function method(this: unknown) {
        return this
      }
      const child = { method }
      const context = {
        obj: { child },
        get key() {
          events.push('key')
          return 'method'
        },
      }
      const result = run(source, context, {
        propertyAccess({ target, key, kind }) {
          events.push(`${kind}:${String(key)}`)
          return Reflect.get(target as object, key)
        },
        isCallableAllowed({ fn, thisValue, kind }) {
          events.push(kind)
          return fn === method && thisValue === child
        },
      })
      expect(result).toBe(child)
      expect(events).toEqual([
        'property:child',
        'key',
        'method:method',
        source.endsWith('`') ? 'tagged-template' : 'call',
      ])
    },
  )

  test('an inner short circuit does not skip a required outer call or tag', () => {
    const context = { obj: null }
    expect(() => run('(obj?.child[missing])()', context)).toThrow('is not a function')
    expect(() => run('(obj?.child[missing])()?.x', context)).toThrow('is not a function')
    expect(() => run('(obj?.child[missing])`tag`', context)).toThrow(
      'Template tag must be a function',
    )
    expect(run('(obj?.child[missing])?.(missing).x', context)).toBeUndefined()
    expect(run('(obj?.method)?.(missing).x', { obj: {} })).toBeUndefined()
    expect(() => run('(obj?.child.fn)?.()', { obj: { child: null } })).toThrow('null')
    expect(() => run('((obj?.child).fn)?.()', context)).toThrow('undefined')
  })

  test('copied and returned functions have no implicit receiver', () => {
    function getThis(this: unknown) {
      return this
    }
    const factory = () => getThis
    const context = { obj: { getThis, factory } }
    const options: EvalOptions = { isCallableAllowed: ({ fn }) => fn === getThis || fn === factory }
    expect(run('(obj?.getThis)', context, options)).toBe(getThis)
    expect(run('(0, obj?.getThis)()', context, options)).toBeUndefined()
    expect(run('(obj?.factory())()', context, options)).toBeUndefined()
    expect(() => run('(obj?.getThis)()', context)).toThrow('not permitted')
    expect(() => run('(obj?.getThis)()', context, { allowCalls: false })).toThrow('not enabled')
  })

  test.each(['(obj?.fn)()', '(obj?.fn)?.()', '(obj?.fn)`tag`'])(
    'charges exactly one step each for call, grouped member and receiver in %s',
    (source) => {
      const fn = () => 1
      const context = { obj: { fn } }
      const options: EvalOptions = { isCallableAllowed: (details) => details.fn === fn }
      expect(run(source, context, { ...options, maxSteps: 3 })).toBe(1)
      expect(() => run(source, context, { ...options, maxSteps: 2 })).toThrow(
        'Maximum evaluation steps',
      )
    },
  )
})
