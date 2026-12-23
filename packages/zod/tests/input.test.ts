import { describe, expect, test } from 'vitest'

import { checkInput, type InputLimits } from '../src/input.js'

const limits: InputLimits = { maxInputDepth: 8, maxInputNodes: 64, maxInputLength: 128 }

describe('JSON input limits', () => {
  test('charges root scalars and leaf values at the same depth and length boundaries', () => {
    const shallow = { ...limits, maxInputDepth: 1, maxInputLength: 2 }
    expect(checkInput('🌱', shallow)).toBeUndefined()
    expect(checkInput('🌱a', shallow)).toContain('length')
    expect(checkInput([], shallow)).toBeUndefined()
    expect(checkInput([null], shallow)).toContain('depth')
    expect(checkInput({ a: false }, shallow)).toContain('depth')
    const exact = { ...shallow, maxInputDepth: 3 }
    expect(checkInput([[1], [true], ['a'], ['b'], []], exact)).toBeUndefined()
    expect(checkInput([[1], [true], ['a'], ['bc'], []], exact)).toContain('length')
    expect(checkInput([[[]], [[]]], exact)).toBeUndefined()
    expect(checkInput([[[]], [[false]]], exact)).toContain('depth')
  })

  test('charges containers, primitives and repeated references on each path', () => {
    const row = Object.freeze(Object.assign(Object.create(null) as object, { name: 'Ada' }))
    const rows = Object.freeze([row, row])
    const exact = { maxInputDepth: 3, maxInputNodes: 5, maxInputLength: 14 }

    expect(checkInput(rows, exact)).toBeUndefined()
    expect(checkInput(rows, { ...exact, maxInputDepth: 2 })).toContain('depth')
    expect(checkInput(rows, { ...exact, maxInputNodes: 4 })).toContain('node count')
    expect(checkInput(rows, { ...exact, maxInputLength: 13 })).toContain('length')
  })

  test('counts UTF-16 code units, excluding array indices', () => {
    const input = [{ '🌱': 'a🌱' }, false, null, 0, -1.5]
    expect(checkInput(input, { ...limits, maxInputLength: 5 })).toBeUndefined()
    expect(checkInput(input, { ...limits, maxInputLength: 4 })).toContain('length')
  })

  test('counts the root even when it has no children', () => {
    expect(checkInput([], { ...limits, maxInputNodes: 0 })).toContain('node count')
    expect(checkInput(null, { ...limits, maxInputDepth: 0 })).toContain('depth')
    expect(
      checkInput(false, { maxInputNodes: 1, maxInputDepth: 1, maxInputLength: 0 }),
    ).toBeUndefined()
  })

  test('rejects cycles and oversized sparse arrays', () => {
    const cycle: unknown[] = []
    cycle.push({ children: cycle })
    expect(checkInput(cycle, limits)).toContain('circular')
    expect(checkInput(Object.assign([], { length: 2 ** 32 - 1 }), limits)).toContain('node count')
  })

  test('rejects values and properties that cannot round-trip through JSON', () => {
    class Row {}
    class Rows extends Array {}
    const invalid = [
      NaN,
      Infinity,
      -Infinity,
      1n,
      undefined,
      Symbol('value'),
      () => null,
      new Date(),
      new Row(),
      new Rows(),
      new Map(),
      Object.assign([], { length: 1 }),
      Object.assign([], { extra: true }),
      Object.assign([], { length: 1, extra: true }),
      { [Symbol('key')]: 1 },
      Object.defineProperty({}, 'hidden', { value: true }),
    ]
    for (const value of invalid) {
      expect(checkInput({ nested: value }, limits)).toBeTypeOf('string')
    }
  })

  test.each(['__proto__', 'prototype', 'constructor'])('rejects the key %s', (key) => {
    expect(checkInput([{ [key]: null }], limits)).toContain(key)
  })

  test('inspects descriptors without invoking getters', () => {
    let reads = 0
    for (const target of [[], {}]) {
      Object.defineProperty(target, '0', {
        enumerable: true,
        get() {
          reads++
          return 1
        },
      })
      expect(checkInput(target, limits)).toContain('data properties')
    }
    expect(reads).toBe(0)
  })

  test('reports reflection failures as invalid input', () => {
    const { proxy, revoke } = Proxy.revocable({}, {})
    revoke()
    expect(checkInput(proxy, limits)).toContain('inspected')
  })
})
