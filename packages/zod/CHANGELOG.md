# @pure-expr/zod Changelog

## 0.0.1 - 2026-12-24

### Added

- Resolve named schemas and JSON constants from `options.scope` in source and external ESTree. Check dependency cycles and expansion budgets and inline resolved names in saved definitions and canonical ESTree.
- Use Zod’s direct `.default()` and parsed `.prefault()` semantics. Copy compound fallbacks deeply with a per-document budget.
- Support ordered custom errors and single-expression `.refine()` predicates with relative paths. Limit callback steps and message length.
- Delegate `.extend()`, `.safeExtend()`, `.pick()`, `.omit()`, `.required()` and `.partial()` to Zod. Export restricted `.meta()` annotations to native Zod and JSON Schema.
- Compile restricted Zod expressions and saved JSON definitions into reusable validators. `validate`, `safeParse` and `parse` check JSON input and recheck the output for defaults, prefaults and exhaustive records.
- Inspect the original expression and source locations with `parseSchema`, reuse its validator through `parsed.compiled`, and check edited or external ESTree expressions with `compileSchemaAst`.
- Save a deeply frozen definition snapshot or export a native Zod schema, a normalized ESTree expression or an input or output JSON Schema. Exact-length constraints produce matching Zod issues in generated code. Empty tuples export without empty schema lists.
- Support inclusive bounds, nonempty strings and arrays, optional and nullable values, literal sets, constrained record keys and tagged unions.
- Report schema failures with a `SchemaError` code, a definition path and a source location where available. Configure separate limits for source, AST, definitions and documents. Unknown limit names and invalid values throw `RangeError`.

### Changes from the workspace prototype

- Follow Zod 4 object behavior. `z.object` strips unknown fields, `z.strictObject` rejects them and `z.looseObject` preserves them. Use `strictObject` for earlier prototype definitions that depended on strict shapes.
- Preserve all checks and object operations in order, including `abort` options. Use native refinement truthiness. Put message callbacks in `{ error: ... }`.
- Require `pure-expr@^0.5.1` for the new parser helpers, operator guards and data property policy. The Zod dependency remains `^4.6.7`.
- Use the core binding store and evaluator for static arguments, including scoped field reads, arithmetic and templates. Reuse the parser's identifier, operator, location and limit APIs.
