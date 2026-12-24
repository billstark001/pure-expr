import { describe, expect, test } from 'vitest'

import {
  compile,
  type EvalOptions,
  evaluate,
  JSEvalError,
  ownDataPropertyAccess,
} from '../src/index.js'

describe.each(['direct', 'compiled'])('own data property policy (%s)', (entry) => {
  const options = { propertyAccess: ownDataPropertyAccess }
  const run = (source: string, input: object) =>
    entry === 'direct' ? evaluate(source, input, options) : compile(source, options).evaluate(input)

  test('reads data on objects, primitives, arrays and symbol keys, including missing fields', () => {
    const id = Symbol('id')
    const o = Object.create({ parent: 42 })
    Object.defineProperty(o, id, { value: 5 })
    const input = { id, o, name: 'Ada', list: ['x'] }
    expect(run('[o[id], name.length, list[0], o.parent, o.missing]', input)).toEqual([
      5,
      3,
      'x',
      undefined,
      undefined,
    ])
    expect(run('(({parent = 7}) => parent)(o)', input)).toBe(7)
    expect(() => run('o.constructor', input)).toThrow('not permitted')
  })

  test('checks write targets before the right operand and reads only when needed', () => {
    const writeOptions = { ...options, writes: 'commit', allowMemberWrites: true } as const
    const o = { value: 1 }
    const write = (source: string) =>
      entry === 'direct'
        ? evaluate(source, { o }, writeOptions)
        : compile(source, writeOptions).evaluate({ o })
    for (const source of [
      'o.constructor = missing',
      'o.constructor += missing',
      'o.constructor++',
    ]) {
      expect(() => write(source)).toThrow("property 'constructor' is not permitted")
    }
    expect(write('o.value += 2, ++o.value')).toBe(4)
    Object.defineProperty(o, 'value', {
      get() {
        throw new Error('unexpected getter')
      },
      set() {},
    })
    expect(write('o.value = 5')).toBe(5)
    expect(() => write('o.value += 2')).toThrow('accessor')
    expect(() => write('++o.value')).toThrow('accessor')
  })

  test('never invokes a getter during reads, destructuring or copying', () => {
    let reads = 0
    const get = () => ++reads
    const prototype = Object.defineProperty({}, 'inherited', { get })
    const o = Object.defineProperty(Object.create(prototype), 'key', { get, enumerable: true })
    expect(run('o.inherited', { o })).toBeUndefined()
    for (const source of ['o.key', '(({key}) => key)(o)', '({...o})', '(({...rest}) => rest)(o)']) {
      expect(() => run(source, { o })).toThrow(JSEvalError)
    }
    const setter = Object.defineProperty({}, 'key', { set() {} })
    expect(() => run('o.key', { o: setter })).toThrow('accessor')
    expect(reads).toBe(0)
  })
})

test('ownDataPropertyAccess blocks reserved keys even in legacy spread mode', () => {
  expect(() =>
    ownDataPropertyAccess({
      target: { constructor: 1 },
      key: 'constructor',
      kind: 'property',
      node: { type: 'MemberExpression' },
    }),
  ).toThrow('not permitted')
  expect(() =>
    evaluate(
      '({...o})',
      { o: { constructor: 1 } },
      {
        propertyAccess: ownDataPropertyAccess,
        objectLiteralMode: 'none',
      },
    ),
  ).toThrow('not permitted')
})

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
