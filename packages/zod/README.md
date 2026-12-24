# @pure-expr/zod

Compile a restricted Zod expression or a saved JSON definition and reuse it to validate JSON documents. The compiler reads the [pure-expr](https://github.com/billstark001/pure-expr/tree/main/packages/pure-expr) syntax tree and uses its evaluator for static arguments, error messages and refinement expressions. The application owns storage and the lifecycle of its definitions.

## Try the prototype

This workspace prototype depends on `pure-expr@^0.5.1` and `zod@^4.6.7`. The npm release workflow currently covers only `pure-expr` and `@pure-expr/template`. From the workspace root, install dependencies, run the tests, and build the package with its core dependency.

```sh
pnpm install
pnpm --filter @pure-expr/zod run test
pnpm --filter @pure-expr/zod... run build
```

To try the built package directly, run this from the same workspace root.

```sh
cd packages/zod
node --input-type=module -e "import { compileSchema } from '@pure-expr/zod'; console.log(compileSchema('z.int()').validate(42))"
```

In a workspace consumer, import the package by name.

```ts
import { compileSchema } from '@pure-expr/zod'

const account = compileSchema(`
  z.strictObject({
    name: z.string().min(1).max(100),
    role: z.enum(["editor", "viewer"]).default("viewer"),
    age: z.int().nonnegative().optional()
  })
`)

account.parse({ name: 'Ada' }) // { name: 'Ada', role: 'viewer' }
account.validate({ name: 'Ada', age: 0 }) // true

const result = account.safeParse({ name: 'Ada', age: -1 })
if (!result.success) {
  console.log(result.error.issues[0].path) // ['age']
}

const saved = JSON.stringify(account.definition)
const restored = compileSchema(JSON.parse(saved))
restored.safeParse({ name: 'Lin' }).success // true
```

As in Zod, `z.object` strips unknown keys, `z.strictObject` rejects them and `z.looseObject` retains them. Use `validate` when you only need a boolean, `safeParse` for data or issues, and `parse` to throw on failure. All three enforce the same document limits. Calling `toZod()` gives you the native Zod schema without the package's JSON checks or data limits.

For an editor, call `const parsed = parseSchema(source, options)` once. Use `parsed.ast` for source locations and `parsed.compiled` to validate the original expression. The validator shares the frozen `parsed.definition` snapshot. After an edit, call `compileSchemaAst(parsed.ast, options)` to check the new tree. Choose limits in the application and apply them again when restoring a saved definition.

Use `.default(value)` for a ready-to-return fallback. Zod bypasses inner validation for that value. Use [`.prefault(value)`](docs/schemas.md#defaults) to validate the fallback and fill nested defaults. Compound fallbacks are copied deeply on every use.

## Named schemas and constants

Pass `scope` alongside the limits in the second argument. The compiler resolves references for this call, checks for cycles and saves a self-contained definition.

```ts
import { compileSchema } from '@pure-expr/zod'

const range = compileSchema(
  `Bounds.extend({
    tags: z.string().array().default(TAGS),
    label: z.string().min(2, { error: i => "Minimum length " + i.minimum })
  }).refine(r => r.end >= r.start, { error: "Invalid interval", path: ["end"] })
    .meta({ title: "Interval" })`,
  {
    scope: {
      schemas: { Bounds: 'z.object({ start: z.int(), end: z.int() })' },
      values: { TAGS: ['draft'] },
    },
    maxCallbackSteps: 64,
  },
)

range.parse({ start: 1, end: 3, label: 'AM' }) // includes a fresh tags array
range.validate({ start: 5, end: 3, label: 'PM' }) // false
compileSchema(range.definition).validate({ start: 1, end: 2, label: 'AM' }) // true
```

Use original source or ESTree with its scope to edit named references. Use `definition` or `toESTree()` to reuse the expanded schema. JSON Schema carries the shape and permitted metadata. Keep the compiled validator for cross-field rules and diagnostic messages. See the [callback policy](docs/schemas.md#custom-errors-and-refinements) for allowed expressions and failure behavior.

## Package boundaries

`@pure-expr/zod` depends on `pure-expr` for parsing, bindings and restricted evaluation and `zod` for validation. Keep the schema grammar, limits, and conversion between public representations here. The expression engine stays independent of Zod.

| Caller              | Interface                                                           | Responsibility of the caller                                                                         |
| ------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Editor              | `parseSchema(source)`, `compileSchemaAst(ast)`                      | Display source locations, edit the expression, and submit changes for validation.                    |
| Server              | `compileSchema(input)`, `validate(data)`, `safeParse(data)`         | Authorize access, persist definitions, manage versions, migrate documents, and perform database I/O. |
| Type generator      | `toESTree()` or `toZod()`                                           | Choose names, resolve references, print code, and run TypeScript.                                    |
| Forms and API tools | `toJSONSchema({ io: 'input' })` or `toJSONSchema({ io: 'output' })` | Render forms or describe an API contract.                                                            |

Keep printers, type generators, CLI commands, and file access in the consuming project. The [external TypeScript example](https://github.com/billstark001/pure-expr/tree/main/examples/zod-types) prints a normalized Zod expression and lets TypeScript infer `z.input` and `z.output` from the resulting module. The runtime API returns `unknown` for parsed data because a schema supplied at runtime can describe different shapes.

## Documentation

- [Schemas and validation](docs/schemas.md) covers the accepted syntax, definitions, errors, and limits.
- [Changelog](CHANGELOG.md)

## License

[MIT](LICENSE)
