import { compileTemplate, parseTemplate, renderTemplate } from '@pure-expr/template'
import {
  compileSchema,
  compileSchemaAst,
  parseSchema,
  type SchemaDefinitionSnapshot,
  SchemaError,
  type SchemaErrorCode,
} from '@pure-expr/zod'
import type { CallExpression } from 'estree'
import * as core from 'pure-expr'
import { defaultCallPermissionPolicy } from 'pure-expr/call-permission'
import {
  collectScanTokens,
  isBinaryOperator,
  isLogicalOperator,
  isUnaryOperator,
} from 'pure-expr/embedded'

const locate = core.createLocationResolver('a + b')
if (
  !core.isIdentifierName('class') ||
  core.isBindingIdentifier('class') ||
  locate(4, 5).start.column !== 4 ||
  !isBinaryOperator('+') ||
  !isLogicalOperator('??') ||
  !isUnaryOperator('typeof') ||
  core.evaluate('row.toString', { row: {} }, { propertyAccess: core.ownDataPropertyAccess }) !==
    undefined
) {
  throw new Error('Packed core helpers failed')
}

try {
  core.parseExpression('a + b', { maxAstNodes: 1 })
  throw new Error('Expected a parser limit error')
} catch (error) {
  if (!(error instanceof core.JSParseLimitError) || error.maximum !== 1) throw error
}

for (const name of [
  'parseTemplate',
  'compileTemplate',
  'renderTemplate',
  'compileSchema',
  'compileSchemaAst',
  'parseSchema',
]) {
  if (name in core) throw new Error(`Unexpected pure-expr export: ${name}`)
}

// Downleveling ** to Math.pow breaks BigInt in the published bundles.
const powerContext = { base: 2n }
if (
  core.evaluate('2n ** 3n') !== 8n ||
  core.compile('base **= 3n', { writes: 'commit' }).evaluate(powerContext) !== 8n ||
  powerContext.base !== 8n
) {
  throw new Error('Packed BigInt exponentiation failed')
}

const env = core.createEvaluationEnvironment({ data: { count: 2 } })
const options = { evalOptions: { isCallableAllowed: defaultCallPermissionPolicy } }
const source = 'Total {{ count + 1 }}'
// The host policy throws a core JSEvalError. A second bundled copy of the
// evaluator would fail the template renderer's instanceof check.
const denied = renderTemplate(
  '{{ user.missing }}',
  { user: {} },
  {
    evalOptions: { propertyAccess: core.ownPropertyAccess },
  },
)
if (
  denied.errors[0]?.kind !== 'eval' ||
  core.evaluate('count + 1', env) !== 3 ||
  collectScanTokens('count }}', {}).tokens[0]?.value !== 'count' ||
  parseTemplate(source).segments.length !== 2 ||
  compileTemplate(source, options).render(env).output !== 'Total 3' ||
  renderTemplate(source, env, { evalOptions: { maxAstNodes: 1 } }).errors[0]?.kind !== 'parse' ||
  renderTemplate('{{ missing }}', env).errors[0]?.kind !== 'eval'
) {
  throw new Error('Packed expression and template APIs failed to interoperate')
}

const parsed = parseSchema('z.object({ name: z.string().min(1) })')
const snapshot: SchemaDefinitionSnapshot = parsed.compiled.definition
const accepted: boolean = parsed.compiled.validate({ name: 'Ada' })
function rejectsSnapshotEdits(value: typeof parsed.definition) {
  if (value.type !== 'object' || value.properties.name.type !== 'string') return false
  try {
    // @ts-expect-error Nested constraints in the compiled snapshot are read-only.
    value.properties.name.minLength = 0
  } catch (error) {
    return error instanceof TypeError
  }
  return false
}
const code: SchemaErrorCode = new SchemaError('Invalid definition').code
const original: CallExpression = parsed.ast
const schema = compileSchemaAst(original)
const normalized: CallExpression = schema.toESTree()
const expression: core.CallExpression = schema.toESTree()
const restored = compileSchema(schema.definition)
if (
  !accepted ||
  snapshot !== parsed.definition ||
  !rejectsSnapshotEdits(snapshot) ||
  code !== 'invalid_definition' ||
  !original.loc ||
  !compileSchemaAst(normalized).safeParse({ name: 'Ada' }).success ||
  compileSchemaAst(expression).toJSONSchema({ io: 'input' }).additionalProperties !== false ||
  !schema.safeParse({ name: 'Ada' }).success ||
  schema.toZod().safeParse({ name: '' }).success ||
  !restored.safeParse({ name: 'Ada' }).success ||
  restored.safeParse({ name: 'Ada', extra: true }).success
) {
  throw new Error('Packed schema validation failed')
}
