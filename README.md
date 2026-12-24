# pure-expr

This pnpm workspace contains three TypeScript packages. Each builds ESM, CommonJS, and type declarations.

| Package                                              | Purpose                                                                           | Guides                                                                                                                            |
| ---------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| [`pure-expr`](packages/pure-expr/README.md)          | Parse, compile, and evaluate JavaScript-like expressions in a controlled context. | [Expressions](packages/pure-expr/docs/expressions.md) · [Evaluation and safety](packages/pure-expr/docs/evaluation-and-safety.md) |
| [`@pure-expr/template`](packages/template/README.md) | Render text templates with brace or dollar interpolation.                         | [Templates](packages/template/docs/templates.md)                                                                                  |
| [`@pure-expr/zod`](packages/zod/README.md)           | Compile restricted Zod expressions and validate JSON documents (prototype).       | [Schemas and validation](packages/zod/docs/schemas.md)                                                                            |

## Quick Start

Install the packages you import. If you only render templates, `@pure-expr/template` brings in `pure-expr` as a dependency.

```sh
pnpm add pure-expr @pure-expr/template
```

```ts
import { renderTemplate } from '@pure-expr/template'
import { evaluate } from 'pure-expr'

const order = { price: 12, quantity: 3 }
evaluate('price * quantity', order) // 36
renderTemplate('Total: {{ price * quantity }}', order)
// { output: 'Total: 36', errors: [] }
```

Expressions are read-only by default. Function calls require permission. Read the [security and runtime limits](packages/pure-expr/docs/evaluation-and-safety.md#security-and-runtime-limits) before accepting user input.

## Validating JSON documents

The [`@pure-expr/zod` workspace prototype](packages/zod/README.md#try-the-prototype) compiles restricted Zod expressions with optional [named schemas and JSON constants](packages/zod/README.md#named-schemas-and-constants). Reuse the validator for each document, including cross-field checks and custom errors.

```ts
import { compileSchema } from '@pure-expr/zod'

const item = compileSchema(
  'z.object({ count: z.int().nonnegative(), label: z.string().optional() })',
)
item.validate({ count: 2 }) // true
item.parse({ count: 2, extra: true }) // { count: 2 }
```

Zod strips unknown fields by default. Use `z.strictObject` to reject them or `z.looseObject` to keep them. See the [schema language and limits](packages/zod/docs/schemas.md) for the supported subset and the [external build example](examples/zod-types/README.md) for generating a typed Zod module. The npm release workflow currently covers the core and template packages only.

## Migrating from pure-expr 0.4

Starting with `pure-expr` 0.5, import `parseTemplate`, `compileTemplate`, `renderTemplate`, and their associated types from `@pure-expr/template`. Both the old root exports and the `pure-expr/template` entrypoint have been removed.

```diff
-import { evaluate, renderTemplate } from 'pure-expr';
-import { compileTemplate } from 'pure-expr/template';
+import { evaluate } from 'pure-expr';
+import { compileTemplate, renderTemplate } from '@pure-expr/template';
```

Template syntax and options are unchanged. JavaScript template literals and tagged templates remain part of the expression language in `pure-expr`.

## Development

- [Local checks and benchmarks](docs/development.md)
- [Generate TypeScript types from a Zod expression](examples/zod-types/README.md)
- [Publishing packages to npm](docs/publishing.md)
- [Core changelog](CHANGELOG.md)
- [Template changelog](packages/template/CHANGELOG.md)
- [Zod changelog](packages/zod/CHANGELOG.md)

## License

[MIT](LICENSE)
