# Development and Publishing

## Local Development

The private workspace root holds the shared build tools, test runner, and benchmarks. Use Node.js 22.12+ or 24 and the pnpm version pinned in the root `package.json`. Run the following commands at the repository root.

```sh
pnpm install
pnpm run ci
```

`pnpm run ci` checks lint rules, formatting, and types, then runs tests, builds, and package checks for both [pure-expr](../packages/pure-expr/README.md) and [@pure-expr/template](../packages/template/README.md). The package check installs the tarballs in a temporary project and exercises TypeScript, ESM, and CommonJS imports. It does not publish anything. CI runs on Node.js 22 and 24.

Oxlint uses `oxlint-tsgolint` to detect deprecated API usage, unhandled promises, and other issues that require type information. TypeScript checks the workspace separately with `tsc`.

Oxlint sorts named imports within braces. Oxfmt sorts import statements and preserves the relative order of side-effect imports. Install the recommended Oxc extension in VS Code to use the same settings on save.

| Task                                            | Command                                                                            |
| ----------------------------------------------- | ---------------------------------------------------------------------------------- |
| Apply lint fixes and format files               | `pnpm run fix`                                                                     |
| Format files and sort import statements         | `pnpm run format`                                                                  |
| Check lint and formatting without writing files | `pnpm run check`                                                                   |
| Run one check                                   | `pnpm run lint`, `pnpm run format:check`, or `pnpm run typecheck`                  |
| Run all tests                                   | `pnpm run test`                                                                    |
| Run one package's tests                         | `pnpm --filter pure-expr run test` or `pnpm --filter @pure-expr/template run test` |
| Watch tests or collect coverage                 | `pnpm run test:watch` or `pnpm run coverage`                                       |
| Build both packages in dependency order         | `pnpm run build`                                                                   |
| Check the built packages                        | `pnpm run pack:check`                                                              |

## Package Boundaries

Keep the expression engine independent of the template renderer. The renderer imports the core API from `pure-expr` and uses `pure-expr/embedded` to scan placeholder boundaries, reuse tokens, and enforce the same parser limits as standalone expressions.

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

Update the version in the selected package's `package.json`. Record changes to `pure-expr` in the [root changelog](../CHANGELOG.md). Other packages keep a changelog in their own directory, such as the [template changelog](../packages/template/CHANGELOG.md). Link each new package's changelog from the root changelog.

Run `pnpm run ci` and merge the changes to `main`. Configure npm trusted publishing for the `publish.yml` workflow for each package, or set the `NPM_TOKEN` repository secret with access to the target package.

The [Publish to npm workflow](../.github/workflows/publish.yml) handles one package per run. It checks the workspace, packs the selected package with `pnpm pack`, and uses the resulting tarball for npm. Packing converts the template package's `workspace:^` dependency into a semver range such as `^0.5.0`. Publish `pure-expr` first when the required version is new.

| Package directory    | Package name          | Example GitHub release tag  |
| -------------------- | --------------------- | --------------------------- |
| `packages/pure-expr` | `pure-expr`           | `pure-expr@0.5.0`           |
| `packages/template`  | `@pure-expr/template` | `@pure-expr/template@0.1.0` |

To preview a release, run **Publish to npm** manually in GitHub Actions. Choose the package, Git ref (default `main`), and npm dist-tag (default `latest`). Leave `dry_run` enabled, its default.

Publishing a GitHub release triggers a real publish. Its tag must match the target package's full `name@version`. For a manual publish, clear `dry_run`. The workflow rejects versions that are already published on npm.
