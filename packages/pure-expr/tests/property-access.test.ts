import { describe, expect, test } from 'vitest'

import { compile, type EvalOptions, evaluate, JSEvalError } from '../src/index.js'

describe.each(['default', 'performance'] as const)('%s object copy policy', (functionMode) => {
  test.each(['({...o})', '(({...rest}) => rest)(o)'])(
    '%s uses the same policy for each key',
    (source) => {
      const id = Symbol('id')
      const o = {
        get value() {
          throw new Error('the policy should replace this getter')
        },
        [id]: 3,
      }
      Object.defineProperty(o, 'hidden', { value: 4 })
      const seen: (string | symbol)[] = []
      for (const objectLiteralMode of [
        'filter-blocked',
        'safe',
        'plain-object-only',
        'none',
      ] as const) {
        const options: EvalOptions = {
          functionMode,
          objectLiteralMode,
          propertyAccess: ({ target, key, kind }) => {
            expect(target).toBe(o)
            expect(kind).toBe('property')
            seen.push(key)
            return 10
          },
        }
        for (const run of [
          () => evaluate(source, { o }, options),
          () => compile(source, options).evaluate({ o }),
        ]) {
          seen.length = 0
          expect(run()).toEqual({ value: 10, [id]: 10 })
          expect(seen).toEqual(['value', id])
        }
      }
    },
  )

  test('rest skips keys already read and filters blocked keys before invoking the policy', () => {
    const seen: (string | symbol)[] = []
    const input = { o: { x: 1, constructor: 2, y: 3 } }
    const options: EvalOptions = {
      functionMode,
      propertyAccess: ({ key }) => {
        seen.push(key)
        return 7
      },
    }
    const source = '(({x,...r})=>[x,r])(o)'
    expect(evaluate(source, input, options)).toEqual([7, { y: 7 }])
    expect(seen).toEqual(['x', 'y'])
    expect(() =>
      compile('({...o})', {
        functionMode,
        propertyAccess: () => {
          throw new JSEvalError('denied')
        },
      }).evaluate(input),
    ).toThrow('denied')
  })
})

test('rest charges for enumerating excluded keys without reading them twice', () => {
  const source = '(({x,y,...rest}) => rest)(o)'
  const input = { o: { x: 1, y: 2 } }
  expect(() => evaluate(source, input, { maxSteps: 5 })).toThrow('Maximum evaluation steps')
  expect(compile(source, { maxSteps: 6 }).evaluate(input)).toEqual({})
})

test('legacy spread still counts each copied property against maxSteps', () => {
  expect(() =>
    evaluate('({...o})', { o: { x: 1, y: 2 } }, { objectLiteralMode: 'none', maxSteps: 3 }),
  ).toThrow('Maximum evaluation steps')
})
