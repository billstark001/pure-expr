import { describe, expect, test } from 'vitest'

import {
  compile,
  createEvaluationEnvironment,
  type EvalOptions,
  evaluate,
  JSEvalError,
} from '../src/index.js'

describe.each(['default', 'performance'] as const)('%s identifier resolution', (functionMode) => {
  describe.each(['direct', 'compiled'])('%s', (entry) => {
    const run = (source: string, input: object, options: EvalOptions) =>
      entry === 'direct'
        ? evaluate(source, input, options)
        : compile(source, options).evaluate(input)

    test('typeof only suppresses unresolved names', () => {
      const options = { functionMode }
      for (const input of [{}, createEvaluationEnvironment({ data: {}, capabilities: {} })]) {
        expect(run('typeof missing', input, options)).toBe('undefined')
        expect(run('(() => typeof missing)()', input, options)).toBe('undefined')
        expect(() => run('typeof missing.x', input, options)).toThrow('is not defined')
        expect(() => run('typeof process', input, options)).toThrow('not permitted')
        expect(() => run('typeof x', input, { ...options, maxSteps: 1 })).toThrow(
          'Maximum evaluation steps',
        )
      }
      const input = {
        get x() {
          throw new JSEvalError('read failed')
        },
      }
      expect(() => run('typeof x', input, options)).toThrow('read failed')
    })

    test('default parameters cannot read or assign later bindings before initialization', () => {
      const options = { functionMode, allowAssignments: true }
      for (const source of [
        '((x=typeof y,y)=>x)()',
        '((x=(y=1),y)=>x)()',
        '((x=(() => y=1)(),y)=>x)()',
      ]) {
        expect(() => run(source, { y: 5 }, options)).toThrow('before initialization')
      }
      expect(run('((x=1,y=(x=2))=>x)()', {}, options)).toBe(2)
    })
  })
})
