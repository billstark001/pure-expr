import { describe, expect, test } from 'vitest'

import { compile, evaluate, JSEvalError } from '../src/index.js'

describe.each([
  ['evaluate', 'default'],
  ['evaluate', 'performance'],
  ['compile', 'default'],
  ['compile', 'performance'],
] as const)('%s array bindings in %s mode', (entry, functionMode) => {
  function run(source: string, context: object, maxSteps?: number) {
    const options = { functionMode, maxSteps }
    return entry === 'evaluate'
      ? evaluate(source, context, options)
      : compile(source, options).evaluate(context)
  }

  test('evaluates defaults between iterator reads and closes before the body', () => {
    const events: string[] = []
    function* items() {
      try {
        events.push('first')
        yield undefined
        events.push('second')
        yield 2
        throw new Error('unexpected third read')
      } finally {
        events.push('close')
      }
    }
    const context = {
      items: items(),
      get fallback() {
        events.push('default')
        return 1
      },
      get offset() {
        events.push('body')
        return 3
      },
    }
    expect(run('(([x=fallback,y]) => x+y+offset)(items)', context)).toBe(6)
    expect(events).toEqual(['first', 'default', 'second', 'close', 'body'])
  })

  test('opens and closes even an empty pattern without reading a value', () => {
    const events: string[] = []
    const items = {
      get [Symbol.iterator]() {
        events.push('open')
        return () => ({
          next() {
            throw new Error('unexpected read')
          },
          return() {
            events.push('close')
            return { done: true }
          },
        })
      },
    }
    expect(run('(([])=>1)(items)', { items })).toBe(1)
    expect(events).toEqual(['open', 'close'])
    expect(() => run('(([])=>1)(items)', { items: {} })).toThrow(JSEvalError)
  })

  test('skips elided values and stops calling next after exhaustion', () => {
    let count = 0
    const items = {
      [Symbol.iterator]() {
        return {
          next() {
            count++
            if (count === 1) {
              return {
                done: false,
                get value() {
                  throw new Error('elided value')
                },
              }
            }
            if (count === 2) return { done: true }
            throw new Error('already exhausted')
          },
          return() {
            throw new Error('already exhausted')
          },
        }
      },
    }
    expect(run('(([,x=1,y=2,...r])=>[x,y,r])(items)', { items })).toEqual([1, 2, []])
    expect(count).toBe(2)
  })

  test('charges each yielded item, including elisions and rest, and closes on overflow', () => {
    const context = { items: [1, 2, 3] }
    expect(run('(([x])=>x)(items)', context, 5)).toBe(1)
    expect(() => run('(([,x])=>x)(items)', context, 5)).toThrow('Maximum evaluation steps')
    expect(run('(([x,...r])=>r)(items)', context, 7)).toEqual([2, 3])
    let closed = false
    function* items() {
      try {
        yield 1
        yield 2
        throw new Error('read past budget')
      } finally {
        closed = true
      }
    }
    expect(() => run('(([x,...r])=>r)(items)', { items: items() }, 4)).toThrow(
      'Maximum evaluation steps',
    )
    expect(closed).toBe(true)
  })

  test('preserves a binding error when iterator cleanup also fails', () => {
    const items = {
      [Symbol.iterator]() {
        let done = false
        return {
          next() {
            const result = { done, value: undefined }
            done = true
            return result
          },
          return() {
            throw new Error('close failed')
          },
        }
      },
    }
    expect(() => run('(([x=missing])=>x)(items)', { items })).toThrow('is not defined')
    expect(() => run('(([x])=>x)(items)', { items })).toThrow('close failed')
  })

  test('does not close an iterator that failed while producing the value', () => {
    let closed = false
    const items = {
      [Symbol.iterator]() {
        return {
          next: () => ({
            done: false,
            get value() {
              throw new Error('value failed')
            },
          }),
          return() {
            closed = true
            return { done: true }
          },
        }
      },
    }
    expect(() => run('(([x])=>x)(items)', { items })).toThrow('value failed')
    expect(closed).toBe(false)
  })
})
