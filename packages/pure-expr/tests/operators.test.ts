import { describe, expect, test } from 'vitest'

import { isBinaryOperator, isLogicalOperator, isUnaryOperator } from '../src/embedded.js'
import {
  compileExpression,
  evaluate,
  JSParseError,
  parseExpression,
  scanExpression,
} from '../src/index.js'
import {
  ASSIGNMENT_OPERATOR_INFO,
  BINARY_OPERATOR_INFO,
  LOGICAL_OPERATOR_INFO,
  UNARY_OPERATOR_INFO,
  UPDATE_OPERATOR_INFO,
} from '../src/operators.js'

describe('operator registry contracts', () => {
  test('embedded guards check unknown values without coercing them to property keys', () => {
    const object = {
      [Symbol.toPrimitive]() {
        throw new Error('unexpected coercion')
      },
    }
    for (const value of [
      object,
      Symbol('op'),
      null,
      true,
      0,
      'constructor',
      '__proto__',
      'delete',
      '+=',
    ]) {
      expect(isBinaryOperator(value)).toBe(false)
      expect(isLogicalOperator(value)).toBe(false)
      expect(isUnaryOperator(value)).toBe(false)
    }
    expect(isBinaryOperator('&&')).toBe(false)
    expect(isLogicalOperator('|')).toBe(false)
    expect(isUnaryOperator('++')).toBe(false)
  })

  test('parses every registered binary operator', () => {
    for (const operator of Object.keys(BINARY_OPERATOR_INFO)) {
      expect(isBinaryOperator(operator)).toBe(true)
      expect(parseExpression(`left ${operator} right`, { allowIn: true })).toMatchObject({
        type: 'BinaryExpression',
        operator,
      })
    }
  })

  test('parses every registered logical operator', () => {
    for (const operator of Object.keys(LOGICAL_OPERATOR_INFO)) {
      expect(isLogicalOperator(operator)).toBe(true)
      expect(parseExpression(`left ${operator} right`)).toMatchObject({
        type: 'LogicalExpression',
        operator,
      })
    }
  })

  test('parses every registered unary operator', () => {
    for (const operator of Object.keys(UNARY_OPERATOR_INFO)) {
      expect(isUnaryOperator(operator)).toBe(true)
      expect(parseExpression(`${operator} value`)).toMatchObject({
        type: 'UnaryExpression',
        operator,
      })
    }
  })

  const assignmentCases: ReadonlyArray<readonly [string, number]> = [
    ['=', 2],
    ['+=', 5],
    ['-=', 1],
    ['*=', 6],
    ['/=', 1.5],
    ['%=', 1],
    ['**=', 9],
    ['<<=', 12],
    ['>>=', 0],
    ['>>>=', 0],
    ['|=', 3],
    ['^=', 1],
    ['&=', 2],
    ['||=', 3],
    ['&&=', 2],
    ['??=', 3],
  ]

  test('the assignment execution matrix covers the complete registry', () => {
    expect(assignmentCases.map(([operator]) => operator).sort()).toEqual(
      Object.keys(ASSIGNMENT_OPERATOR_INFO).sort(),
    )
  })

  test.each(assignmentCases)(
    'supports %s through parse, direct, and compiled paths',
    (operator, expected) => {
      const source = `value ${operator} 2`
      expect(parseExpression(source, { allowAssignments: true })).toMatchObject({
        type: 'AssignmentExpression',
        operator,
      })
      expect(() => parseExpression(source)).toThrow('read-only expressions')
      expect(evaluate(source, { value: 3 }, { writes: 'overlay' })).toBe(expected)
      expect(compileExpression(source, { writes: 'overlay' }).evaluate({ value: 3 })).toBe(expected)
    },
  )

  test('assignment expressions remain right-associative', () => {
    expect(parseExpression('left = right += 2', { allowAssignments: true })).toMatchObject({
      type: 'AssignmentExpression',
      operator: '=',
      right: {
        type: 'AssignmentExpression',
        operator: '+=',
      },
    })
  })

  const binaryCases: ReadonlyArray<readonly [string, unknown, unknown, unknown]> = [
    ['|', 5, 2, 7],
    ['^', 5, 3, 6],
    ['&', 5, 3, 1],
    ['==', '2', 2, true],
    ['!=', '2', 2, false],
    ['===', '2', 2, false],
    ['!==', '2', 2, true],
    ['<', 1, 2, true],
    ['>', 2, 1, true],
    ['<=', 2, 2, true],
    ['>=', 2, 2, true],
    ['in', 'key', { key: true }, true],
    ['instanceof', new Date(0), Date, true],
    ['<<', 3, 2, 12],
    ['>>', -8, 2, -2],
    ['>>>', -1, 1, 2_147_483_647],
    ['+', 3, 2, 5],
    ['-', 3, 2, 1],
    ['*', 3, 2, 6],
    ['/', 3, 2, 1.5],
    ['%', 3, 2, 1],
    ['**', 3, 2, 9],
  ]

  test('the binary execution matrix covers the complete registry', () => {
    expect(binaryCases.map(([operator]) => operator).sort()).toEqual(
      Object.keys(BINARY_OPERATOR_INFO).sort(),
    )
  })

  test.each(binaryCases)(
    'executes binary %s through direct and compiled paths',
    (operator, left, right, expected) => {
      const source = `left ${operator} right`
      const context = { left, right }
      expect(evaluate(source, context, { allowIn: true })).toBe(expected)
      expect(compileExpression(source, { allowIn: true }).evaluate(context)).toBe(expected)
    },
  )

  test('exponentiation preserves BigInt values and numeric type errors', () => {
    expect(evaluate('2n ** 3n')).toBe(8n)
    expect(compileExpression('2n ** 3n').evaluate()).toBe(8n)
    for (const [source, error] of [
      ['2n ** 3', TypeError],
      ['2n ** -1n', RangeError],
    ] as const) {
      expect(() => evaluate(source)).toThrow(error)
      expect(() => compileExpression(source).evaluate()).toThrow(error)
    }
  })

  test.each(['-', '+', '!', '~', 'typeof ', 'void ', 'await '])(
    'rejects an unparenthesized %s operand on the left of **',
    (prefix) => {
      const source = prefix + 'x ** 2'
      const options = { allowAwait: true }
      expect(() => parseExpression(source, options)).toThrow(JSParseError)
      expect(() => compileExpression(source, options)).toThrow('Parenthesize')
      expect(() => scanExpression(source, { ...options, incomplete: 'rollback' })).toThrow(
        JSParseError,
      )
      expect(parseExpression('(' + prefix + 'x) ** 2', options).type).toBe('BinaryExpression')
    },
  )

  test.each(['.p', '?.p', '[0]', '()', '`tag`'])(
    'requires grouping before chaining %s after a postfix update',
    (suffix) => {
      const options = { allowAssignments: true }
      expect(() => parseExpression('x++' + suffix, options)).toThrow(JSParseError)
      expect(() => parseExpression('x--' + suffix, options)).toThrow(JSParseError)
      expect(() => parseExpression('(x++)' + suffix, options)).not.toThrow()
    },
  )

  test('allows unary exponents while preserving right associativity', () => {
    expect(evaluate('2 ** -2')).toBe(0.25)
    expect(compileExpression('2 ** -(2 ** 2)').evaluate()).toBe(1 / 16)
    expect(compileExpression('(-2) ** 2 ** 3').evaluate()).toBe(256)
    expect(() => parseExpression('2 ** -2 ** 2')).toThrow(JSParseError)
    expect(() => parseExpression('-(x) ** 2')).toThrow(JSParseError)
  })

  test('template substitutions share topic scope and preserve explicit grouping', () => {
    expect(evaluate('2 |> `value: ${%}`')).toBe('value: 2')
    expect(compileExpression('`${2 |> (% ? 1 : 0)}`').evaluate()).toBe('1')
    expect(evaluate('2 |> `${`${% + 1}`}`')).toBe('3')
    expect(() => parseExpression('`${%}`')).toThrow('only allowed inside a pipeline')
    expect(() => parseExpression('`${2 |> % ? 1 : 0}`')).toThrow('unparenthesized')
    expect(() => parseExpression('`${-2 ** 2}`')).toThrow(JSParseError)
    expect(evaluate('`${(-2) ** 2}`')).toBe('4')
  })

  const logicalCases: ReadonlyArray<readonly [string, unknown, unknown, unknown]> = [
    ['&&', true, 2, 2],
    ['||', false, 2, 2],
    ['??', null, 2, 2],
  ]

  test('the logical execution matrix covers the complete registry', () => {
    expect(logicalCases.map(([operator]) => operator).sort()).toEqual(
      Object.keys(LOGICAL_OPERATOR_INFO).sort(),
    )
  })

  test.each(logicalCases)(
    'executes logical %s through direct and compiled paths',
    (operator, left, right, expected) => {
      const source = `left ${operator} right`
      const context = { left, right }
      expect(evaluate(source, context)).toBe(expected)
      expect(compileExpression(source).evaluate(context)).toBe(expected)
    },
  )

  const unaryCases: ReadonlyArray<readonly [string, unknown, unknown]> = [
    ['!', true, false],
    ['~', 1, -2],
    ['+', '2', 2],
    ['-', 1, -1],
    ['typeof', 1, 'number'],
    ['void', 1, undefined],
  ]

  test('the unary execution matrix covers the complete registry', () => {
    expect(unaryCases.map(([operator]) => operator).sort()).toEqual(
      Object.keys(UNARY_OPERATOR_INFO).sort(),
    )
  })

  test.each(unaryCases)(
    'executes unary %s through direct and compiled paths',
    (operator, value, expected) => {
      const source = `${operator} value`
      const context = { value }
      expect(evaluate(source, context)).toBe(expected)
      expect(compileExpression(source).evaluate(context)).toBe(expected)
    },
  )

  const updateCases = [
    ['++', true, 2, 2],
    ['++', false, 1, 2],
    ['--', true, 0, 0],
    ['--', false, 1, 0],
  ] as const

  test('the update execution matrix covers the complete registry', () => {
    expect([...new Set(updateCases.map(([operator]) => operator))].sort()).toEqual(
      Object.keys(UPDATE_OPERATOR_INFO).sort(),
    )
  })

  test.each(updateCases)(
    'supports %s with prefix=%s through parse, direct, and compiled paths',
    (operator, prefix, expected, updated) => {
      const source = prefix ? `${operator}value` : `value${operator}`
      expect(parseExpression(source, { allowAssignments: true })).toMatchObject({
        type: 'UpdateExpression',
        operator,
        prefix,
        argument: { type: 'Identifier', name: 'value' },
      })
      expect(() => parseExpression(source)).toThrow('read-only expressions')

      const directContext = { value: 1 }
      expect(evaluate(source, directContext, { writes: 'commit' })).toBe(expected)
      expect(directContext.value).toBe(updated)

      const compiledContext = { value: 1 }
      expect(compileExpression(source, { writes: 'commit' }).evaluate(compiledContext)).toBe(
        expected,
      )
      expect(compiledContext.value).toBe(updated)
    },
  )

  test('update expressions implement ToNumeric and preserve BigInt results', () => {
    const numericContext = { value: '41' as string | number }
    expect(evaluate('value++', numericContext, { writes: 'commit' })).toBe(41)
    expect(numericContext.value).toBe(42)

    const bigintContext = { value: 1n }
    expect(compileExpression('++value', { writes: 'commit' }).evaluate(bigintContext)).toBe(2n)
    expect(bigintContext.value).toBe(2n)

    const boxedBigintContext: Record<string, unknown> = { value: Object(1n) }
    expect(evaluate('value++', boxedBigintContext, { writes: 'commit' })).toBe(1n)
    expect(boxedBigintContext.value).toBe(2n)
  })

  test('update expression precedence matches ECMAScript', () => {
    expect(evaluate('++value ** 2', { value: 2 }, { writes: 'overlay' })).toBe(9)
    expect(evaluate('value++ ** 2', { value: 2 }, { writes: 'overlay' })).toBe(4)
    expect(evaluate('-value++', { value: 2 }, { writes: 'overlay' })).toBe(-2)
  })

  test('updates lexical arrow bindings without writing the root context', () => {
    for (const functionMode of ['default', 'performance'] as const) {
      const context = { value: 10 }
      expect(
        evaluate('((value) => [value++, ++value, value])(1)', context, {
          writes: 'overlay',
          functionMode,
        }),
      ).toEqual([1, 3, 3])
      expect(context.value).toBe(10)
    }
  })

  test('rejects invalid update targets and postfix updates across line terminators', () => {
    expect(() => parseExpression('++object.value', { allowAssignments: true })).toThrow(
      'Member writes are not enabled',
    )
    expect(() =>
      parseExpression('(left + right)--', {
        allowAssignments: true,
        allowMemberWrites: true,
      }),
    ).toThrow('Only identifiers and member properties can be updated')
    expect(() =>
      parseExpression('object?.value++', {
        allowAssignments: true,
        allowMemberWrites: true,
      }),
    ).toThrow('Only identifiers and member properties can be updated')
    expect(() => parseExpression('value\n++', { allowAssignments: true })).toThrow(
      "Unexpected token '++' after expression",
    )
  })
})
