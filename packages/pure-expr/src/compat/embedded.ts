import { warnDeprecatedImport } from './warn.js'

warnDeprecatedImport('pure-expr/expr/embedded', 'pure-expr/embedded')

export {
  /** @deprecated Import from `pure-expr/embedded`. */ type CollectedScanTokens,
  /** @deprecated Import from `pure-expr/embedded`. */ collectScanTokens,
  /** @deprecated Import from `pure-expr/embedded`. */ parserOptionsForEvaluation,
  /** @deprecated Import from `pure-expr/embedded`. */ validateSourceLength,
  /** @deprecated Import from `pure-expr/embedded`. */ validateSyntaxBudget,
} from '../embedded.js'
