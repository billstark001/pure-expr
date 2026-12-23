import { compileTemplate, parseTemplate, renderTemplate } from '@pure-expr/template'
import * as core from 'pure-expr'
import { defaultCallPermissionPolicy } from 'pure-expr/call-permission'
import { collectScanTokens } from 'pure-expr/embedded'

for (const name of ['parseTemplate', 'compileTemplate', 'renderTemplate']) {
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
