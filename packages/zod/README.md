# @pure-expr/zod

Compile a restricted Zod expression or a saved JSON definition and reuse it to validate JSON documents. The compiler reads the [pure-expr](https://github.com/billstark001/pure-expr/tree/main/packages/pure-expr) syntax tree without running the expression. The application owns storage and the lifecycle of its definitions.

## Try the prototype

The prototype is available in this workspace. The npm release workflow currently covers only `pure-expr` and `@pure-expr/template`. From the workspace root, install dependencies, run the tests, and build the package with its core dependency.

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

Both `z.object` and `z.strictObject` reject unknown keys in this language. Use `validate` when you only need a boolean, `safeParse` for data or issues, and `parse` to throw on failure. All three enforce the same document limits. Calling `toZod()` gives you the native Zod schema without the package's JSON checks or data limits.

For an editor, call `const parsed = parseSchema(source, limits)` once. Use `parsed.ast` for source locations and `parsed.compiled` to validate the original expression. The validator shares the frozen `parsed.definition` snapshot. After an edit, call `compileSchemaAst(parsed.ast, limits)` to check the new tree. Choose limits in the application and apply them again when restoring a saved definition.

## Package boundaries

`@pure-expr/zod` depends on `pure-expr` for expression parsing and `zod` for validation. Keep the schema grammar, limits, and conversion between public representations here. The expression engine stays independent of Zod.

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
