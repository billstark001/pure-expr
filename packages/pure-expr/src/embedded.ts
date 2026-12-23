/** Shared scanning and validation for expressions embedded in a host language. */
export { parserOptionsForEvaluation } from './evaluator/options.js'
export { validateSourceLength, validateSyntaxBudget } from './parser/budget.js'
export { type CollectedScanTokens, collectScanTokens } from './parser/scanner.js'
