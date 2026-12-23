# pure-expr

This pnpm workspace contains two TypeScript packages. Both ship ESM, CommonJS, and type declarations.

| Package                                              | Purpose                                                                           | Guides                                                                                                                            |
| ---------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| [`pure-expr`](packages/pure-expr/README.md)          | Parse, compile, and evaluate JavaScript-like expressions in a controlled context. | [Expressions](packages/pure-expr/docs/expressions.md) · [Evaluation and safety](packages/pure-expr/docs/evaluation-and-safety.md) |
| [`@pure-expr/template`](packages/template/README.md) | Render text templates with brace or dollar interpolation.                         | [Templates](packages/template/docs/templates.md)                                                                                  |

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
- [Publishing packages to npm](docs/publishing.md)
- [Core changelog](CHANGELOG.md)
- [Template changelog](packages/template/CHANGELOG.md)

## License

[MIT](LICENSE)
