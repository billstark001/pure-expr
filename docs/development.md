# Development

## Local Development

The private workspace root holds the shared build tools, test runner, and benchmarks. Use Node.js 22.12+ or 24 and the pnpm version pinned in the root `package.json`. Run the following commands at the repository root.

```sh
pnpm install
pnpm run ci
```

`pnpm run ci` checks lint rules, formatting, and types, then runs tests, builds, and package checks for [pure-expr](../packages/pure-expr/README.md), [@pure-expr/template](../packages/template/README.md), and [@pure-expr/zod](../packages/zod/README.md). The package check installs the tarballs in a temporary project and exercises TypeScript, ESM, and CommonJS imports. It does not publish anything. CI runs on Node.js 22 and 24.

Oxlint uses `oxlint-tsgolint` to detect deprecated API usage, unhandled promises, and other issues that require type information. TypeScript checks the workspace separately with `tsc`.

Oxlint sorts named imports within braces. Oxfmt sorts import statements and preserves the relative order of side-effect imports. Install the recommended Oxc extension in VS Code to use the same settings on save.

| Task                                            | Command                                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------- |
| Apply lint fixes and format files               | `pnpm run fix`                                                                        |
| Format files and sort import statements         | `pnpm run format`                                                                     |
| Check lint and formatting without writing files | `pnpm run check`                                                                      |
| Run one check                                   | `pnpm run lint`, `pnpm run format:check`, or `pnpm run typecheck`                     |
| Run all tests                                   | `pnpm run test`                                                                       |
| Run one package's tests                         | `pnpm --filter <package-name> run test`, e.g. `pnpm --filter @pure-expr/zod run test` |
| Watch tests or collect coverage                 | `pnpm run test:watch` or `pnpm run coverage`                                          |
| Build all packages in dependency order          | `pnpm run build`                                                                      |
| Check the built packages                        | `pnpm run pack:check`                                                                 |

## Package Boundaries

Add core APIs to the relevant public entrypoint. Keep the deprecated re-exports in `packages/pure-expr/src/compat` at their 0.5.0 surface, including types. The [packed compatibility test](../scripts/fixtures/deprecated.mjs) checks the runtime export lists, shared references and deprecation warnings in ESM and CommonJS.

Keep the expression engine independent of both extensions. The template renderer imports the core API from `pure-expr` and uses `pure-expr/embedded` to scan placeholder boundaries, reuse tokens, and enforce the same parser limits as standalone expressions.

The [Zod package](../packages/zod/README.md) uses the public parser, binding store, evaluation environment and `JSEvaluator` APIs. Use core identifier and operator guards when reading external syntax and `ownDataPropertyAccess` to read JSON constants. It translates a subset of the AST into a JSON definition and builds a validator from it. Keep Zod and all schema-specific rules inside `packages/zod`. Run `pnpm --filter @pure-expr/zod... run build` to build it with its core dependency.

Keep scope resolution local to each compilation in `scope.ts`. Inline dependencies and constants before saving a definition. Check callbacks from source, external AST and saved definitions with the same policy in `callback.ts`. Preserve message order and ensure canonical callbacks use fresh ESTree nodes with safe template escapes. The evaluator receives only the parsed value or selected scalar issue fields.

When extending the [schema language](../packages/zod/docs/schemas.md), normalize aliases in `parser.ts`. For a new definition variant, update the TypeScript union in `definition.ts`, the runtime grammar in `definition-input.ts`, the validator in `compiler.ts` and the canonical expression in `estree.ts`. Test accepted and rejected cases through source, external ESTree and saved definitions. Compare parsed data, issues and input and output JSON Schemas against independently constructed Zod schemas in `native-zod.test.ts`. A round trip alone can preserve an incorrect interpretation.

The [external TypeScript example](../examples/zod-types/README.md) uses the workspace's development dependency on `astring` to print a native Zod declaration. The package check runs the generator against the installed tarball, checks the inferred input and output types with `tsc`, and executes the generated validator. A separate fixed fixture prints a native Zod module and compares its parsed values, defaults and validation issues with the installed package. The unit tests use Ajv to check exported JSON Schemas against their meta-schemas. Keep both tools in the workspace's development dependencies.

Tests resolve these imports to workspace source files. The build keeps them as package imports so consumers share one expression engine. When building the template package from a clean checkout, use `pnpm --filter @pure-expr/template... run build` to build its core dependency first.

## Benchmarks

```sh
pnpm run bench:expr
pnpm run bench:context
pnpm run bench:template
pnpm run bench:lexer
pnpm run bench:scanner
pnpm run bench:strings
```

The expression benchmark compares direct `evaluate(...)` calls with precompiled `compile(...).evaluate(...)` calls across arithmetic, member access, property policies, optional chains, calls, template literals, repeated short expressions, and Hack pipes. It also covers arrow-function creation and invocation for both function backends, snapshot captures, mutable lexical parameters, and parser throughput with and without locations.

The context benchmark compares reference, shallow-snapshot, deep-snapshot, freeze, layered environment, overlay, commit, and transaction policies across small and wide context shapes.

The template benchmark compares direct rendering with compiled templates across member-heavy, call-heavy, HTML-escaped, repeated short, and layered committed-write templates.

The lexer benchmark reports source and token throughput for the default path, raw source retention, number-policy validation, and custom-rule paths.

The scanner benchmark compares strict parsing, complete-expression scanning, interpolation boundaries, incomplete rollback, binding patterns, contextual binding scans, iteration clauses and long comma expressions. Each document operation scans all indicated positions from a fresh start, alternating between two documents. The `line` cases use an explicit newline boundary. The `loc` cases include ESTree locations.

The string benchmark measures parsing and reading quoted strings and template literals, including short inputs, long ASCII and UTF-16 text, and sparse and dense escapes. It also reports approximate V8 heap deltas after retaining either the decoded values or the raw spellings from large documents. Heap deltas fluctuate with garbage collection.

## Publishing

The release workflow accepts `name@version` tags for `pure-expr` and `@pure-expr/template`. Manual runs preview one of those packages. The Zod prototype participates in local and CI tarball checks. See [Publishing packages to npm](publishing.md) for the supported targets and release order.
