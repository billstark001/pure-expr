import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { setImmediate } from 'node:timers/promises'

// Deprecated entrypoints keep their 0.5.0 exports as the public APIs grow.
/** @type {[deprecated: string, replacement: string, names: string[]][]} */
const paths = [
  [
    'pure-expr/expr',
    'pure-expr',
    [
      'JSEvalError',
      'JSEvaluator',
      'JSExpressionParser',
      'JSIncompleteParseError',
      'JSLexError',
      'JSLexer',
      'JSParseError',
      'allowAllCalls',
      'compile',
      'compileExpression',
      'cookTemplate',
      'createBindingStore',
      'createEvaluationEnvironment',
      'createEvaluator',
      'defaultCallPermissionPolicy',
      'evaluate',
      'inheritedPropertyAccess',
      'ownPropertyAccess',
      'parseBindingPattern',
      'parseExpression',
      'parseIterationClause',
      'scanBindingPattern',
      'scanExpression',
      'tokenizeExpression',
    ],
  ],
  ['pure-expr/expr/call-permission', 'pure-expr/call-permission', ['defaultCallPermissionPolicy']],
  [
    'pure-expr/expr/embedded',
    'pure-expr/embedded',
    [
      'collectScanTokens',
      'parserOptionsForEvaluation',
      'validateSourceLength',
      'validateSyntaxBudget',
    ],
  ],
]

const warnings = []
process.on('warning', (warning) => {
  if (warning.code === 'PURE_EXPR_DEPRECATED_IMPORT') warnings.push(warning)
})

for (const load of [(path) => import(path), createRequire(import.meta.url)]) {
  for (const [deprecated, replacement, names] of paths) {
    const current = await load(replacement)
    const legacy = await load(deprecated)
    assert.equal(await load(deprecated), legacy)
    assert.deepEqual(Object.keys(legacy).sort(), names)
    for (const key of names) {
      assert.ok(Object.hasOwn(current, key))
      assert.equal(legacy[key], current[key])
    }

    // Node delivers warnings on the next tick, including with --no-warnings.
    await setImmediate()
    assert.equal(warnings.length, 1)
    const warning = warnings.pop()
    assert.equal(warning.name, 'DeprecationWarning')
    assert.ok(warning.message.includes(`"${deprecated}"`))
    assert.ok(warning.message.includes(`"${replacement}"`))
  }
}
