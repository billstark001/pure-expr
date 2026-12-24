# pure-expr

pure-expr is an ESM-first TypeScript library for evaluating small JavaScript-like expressions against a controlled context. It also exposes its lexer, parser, evaluator, and restricted ESTree AST types.

## Install

```sh
pnpm add pure-expr
```

The package ships ESM and CommonJS entrypoints and targets modern runtimes.

## Entry Points

- `pure-expr` exports the expression APIs, lexer, parser, evaluator, and AST types.
- `pure-expr/call-permission` exports `defaultCallPermissionPolicy`, also available from the root.
- `pure-expr/embedded` provides token scanning, parser checks and operator type guards for embedded expressions.

The deprecated `pure-expr/expr`, `pure-expr/expr/call-permission` and `pure-expr/expr/embedded` paths keep their 0.5.0 exports and emit a warning when loaded. Remove `/expr` from each import path to use the current APIs.

## Basic Usage

Use `evaluate` for a single expression.

```ts
import { evaluate } from 'pure-expr'

const total = evaluate('price * quantity', {
  price: 12,
  quantity: 3,
})
// 36
```

Use `compile` to evaluate the same expression with different inputs.

```ts
import { compile } from 'pure-expr'

const greeting = compile('`Hello ${user.name}!`')

greeting.evaluate({ user: { name: 'Ada' } })
// 'Hello Ada!'
```

Function calls are permission-gated, expressions are read-only by default, and this package is not a general-purpose JavaScript sandbox.

## Text Templates

JavaScript template literals and tagged templates are part of the expression language. For text such as `Hello {{ user.name }}!`, install [`@pure-expr/template`](https://github.com/billstark001/pure-expr/tree/main/packages/template). Starting with 0.5, `parseTemplate`, `compileTemplate`, `renderTemplate`, and their associated types are available there. Update imports from both `pure-expr` and `pure-expr/template`.

## Documentation

- [Expressions](docs/expressions.md) — syntax, parsing, scanning, ASTs, and the lexer
- [Evaluation and safety](docs/evaluation-and-safety.md) — call permissions, context isolation, writes, budgets, and security limits
- [Zod extension prototype](https://github.com/billstark001/pure-expr/tree/main/packages/zod) — validate JSON documents from restricted schema expressions using the parser
- [Changelog](https://github.com/billstark001/pure-expr/blob/main/CHANGELOG.md)

## License

[MIT](LICENSE)
