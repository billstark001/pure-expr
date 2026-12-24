import {
  type BindingStore,
  createEvaluationEnvironment,
  type ExpressionNode,
  JSEvalError,
  JSEvaluator,
  ownDataPropertyAccess,
} from 'pure-expr'

import { readAst } from './ast-input.js'
import {
  checkDefinitionInput,
  type JSONValue,
  SchemaError,
  type SchemaLimits,
} from './definition.js'

export type ReadConstant = (node: ExpressionNode) => JSONValue

// Share a read-only evaluator for all static arguments in this compilation.
// The scope charges only the bindings read by the expression.
export function createConstantReader(
  variables: BindingStore | undefined,
  limits: SchemaLimits,
): ReadConstant {
  const env = createEvaluationEnvironment({ variables })
  const evaluator = new JSEvaluator(env, {
    writes: 'deny',
    allowCalls: false,
    allowRegexLiterals: false,
    propertyAccess: ownDataPropertyAccess,
    objectLiteralMode: 'safe',
    maxSteps: limits.maxAstNodes * 2,
  })
  return (node) => {
    if (node.type === 'Literal') {
      if (
        node.value === null ||
        typeof node.value === 'boolean' ||
        typeof node.value === 'string' ||
        (typeof node.value === 'number' && Number.isFinite(node.value))
      )
        return node.value
      throw new SchemaError('Expected a JSON literal', {
        code: 'invalid_expression',
        loc: node.loc ?? undefined,
      })
    }
    try {
      const value = evaluator.evaluate(readAst(node, limits, true))
      checkDefinitionInput(value, limits)
      return value as JSONValue
    } catch (cause) {
      if (cause instanceof SchemaError) throw cause
      throw new SchemaError('Invalid constant expression', {
        code:
          cause instanceof JSEvalError && cause.node?.type === 'Identifier'
            ? 'invalid_scope'
            : 'invalid_expression',
        loc: node.loc ?? undefined,
        cause,
      })
    }
  }
}
