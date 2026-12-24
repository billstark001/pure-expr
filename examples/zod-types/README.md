# Generate TypeScript types from a schema

This example runs in the consuming application's build. [generate.mjs](generate.mjs) compiles an expression, prints its normalized ESTree with `astring`, and writes a TypeScript module to stdout. Zod infers the input and output types from the generated declaration. The printer and TypeScript are development tools for the consumer.

## Run from this checkout

Run `pnpm run ci` at the workspace root to exercise the example against the packed packages in a temporary project. The check type-checks [`verify.ts`](verify.ts) with the generated module, executes it, and compares a [separate native Zod fixture](../../scripts/fixtures/zod-interop.mjs) with the package validator.

To inspect the generated source directly after `pnpm install`, run the following from the workspace root. Reading the script from stdin lets Node resolve the prototype through the built package's own exports.

```sh
pnpm --filter @pure-expr/zod... run build
cd packages/zod
node --input-type=module < ../../examples/zod-types/generate.mjs
```

## Integrate into a build

Copy `generate.mjs` and `verify.ts` into a project that can resolve `@pure-expr/zod`, for example through a workspace dependency. Run these commands there.

```sh
pnpm add zod@^4.6.7
pnpm add -D astring typescript
node generate.mjs > user.ts
pnpm exec tsc --ignoreConfig --strict --module nodenext --outDir dist verify.ts
node dist/verify.js
```

The example uses TypeScript 7. The `--ignoreConfig` flag lets you check `verify.ts` and its imports with the command-line options even if the project has a `tsconfig.json`. For a project build, include the generated file in your TypeScript project and use your usual type check.

The build resolves `Profile` and `ROLES` from the compilation scope, inlines the fields and enum values, and prints a message callback. The emitted module needs no scope. `UserInput` allows an omitted role. After validation, `User` always has a role of `"editor"` or `"viewer"`. The emitted `z.strictObject` rejects unknown keys. The generated module imports only `zod`. Use `import type { User, UserInput } from './user.js'` if a consumer only needs types.

Regenerate the module before type-checking when the schema changes. If a schema is only known at runtime, use the [validation API](../../packages/zod/docs/schemas.md) and treat the parsed value as `unknown` until the application narrows it. For schemas already written as native TypeScript declarations, Zod's `z.input` and `z.output` work directly.

The example emits a Zod declaration and inferred aliases. A build that needs standalone structural types or Markdown with named references and field comments needs a separate type or documentation generator.

Keep module names and exported identifiers under application control. Only print the tree from `toESTree()`. Printed callbacks run as ordinary JavaScript in the native Zod validator. Use the original compiled schema to enforce the JSON checks, document limits and [callback policy](../../packages/zod/docs/schemas.md#custom-errors-and-refinements).
