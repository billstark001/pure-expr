# @pure-expr/zod Changelog

## Unreleased

### Added

- Compile restricted Zod expressions and saved JSON definitions into reusable validators. `validate`, `safeParse` and `parse` check JSON input and recheck the output when a schema contains defaults.
- Inspect the original expression and source locations with `parseSchema`, reuse its validator through `parsed.compiled`, and check edited or external ESTree expressions with `compileSchemaAst`.
- Save a deeply frozen definition snapshot or export a native Zod schema, a normalized ESTree expression or an input or output JSON Schema. Exact-length constraints produce matching Zod issues in generated code. Empty tuples export without empty schema lists.
- Normalize shorthand for integers, inclusive bounds, nonempty strings and arrays, optional and nullable values, arrays, unions and strict objects into the same definition format.
- Report schema failures with a `SchemaError` code, a definition path and a source location where available. Configure separate limits for source, AST, definitions and documents. Unknown limit names and invalid values throw `RangeError`.
