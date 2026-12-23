# Schemas and validation

Use `compileSchema(input, limits?)` once per definition. It accepts a string containing one complete expression or a `SchemaDefinition` object. The returned `CompiledSchema` can validate many documents synchronously. Only the application supplies limits.

| Method             | Use it when you need                                   |
| ------------------ | ------------------------------------------------------ |
| `validate(value)`  | A boolean indicating whether the document is accepted. |
| `safeParse(value)` | Parsed data with defaults or a Zod error with issues.  |
| `parse(value)`     | Parsed data with defaults and an exception on failure. |

All three check JSON input and enforce the same budgets. For schemas without defaults, `validate` uses Zod's boolean validator, which can stop early on invalid data. Defaults can change document size and introduce gaps in tuples. If a schema contains any defaults, `validate` uses `safeParse` and checks the resulting document too. Use `safeParse` directly if you will need the data or errors.

## Schema language

The compiler reads a restricted ESTree from `pure-expr`. It recognizes the following static constructors and methods. It never looks up a method by name on a host object or exposes `z` to an evaluator.

Pass one self-contained expression or a saved definition. The compiler has no module loader or registry of named schemas. Imports, declarations, references to other variables and existing Zod instances fall outside the input format. Native Zod's `z.object` strips unknown keys by default. In this language both object constructors reject them.

| Syntax                                                      | Meaning                                                                                                                  |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `z.string()`                                                | A string, optionally bounded with `.min(n)`, `.max(n)`, or `.length(n)`.                                                 |
| `z.number()`                                                | A finite number. Supports `.min(n)`, `.max(n)`, `.positive()`, and `.int()` for safe integers.                           |
| `z.boolean()`, `z.null()`                                   | A boolean or the literal null value, respectively.                                                                       |
| `z.literal(value)`                                          | Match one string, finite number, boolean, or null.                                                                       |
| `z.enum(["a", "b"])`                                        | A nonempty list of distinct string literals.                                                                             |
| `z.strictObject({ name: z.string() })`, `z.object({ ... })` | A closed shape with identifier or quoted field names. Both spellings reject unknown fields, including in nested objects. |
| `z.array(item)`                                             | A homogeneous array, optionally bounded with `.min(n)`, `.max(n)`, or `.length(n)`.                                      |
| `z.tuple([first, second])`                                  | A fixed list of item schemas.                                                                                            |
| `z.record(z.string(), value)`                               | String keys with a common value schema. The key schema must be exactly `z.string()`.                                     |
| `z.union([a, b])`                                           | At least two alternatives, tried in order.                                                                               |
| `z.discriminatedUnion("kind", [a, b])`                      | At least two object branches with distinct required literal or enum tags.                                                |

Length bounds are non-negative safe integers. Repeated bounds keep the tightest range. Equal lower and upper length bounds produce one `.length(n)` check, including the `exact` flag on length issues. Apply type-specific constraints before wrapping a schema with `.optional()`, `.nullable()`, or `.default(value)`. Use `.describe("text")` for a description.

### Additional spellings

The following expressions normalize to the same saved definitions and ESTree output as their equivalents. In this table `T`, `A` and `B` stand for complete schema expressions.

| Accepted syntax                                 | Equivalent expression          |
| ----------------------------------------------- | ------------------------------ |
| `z.int()`                                       | `z.number().int()`             |
| `T.gte(n)`, `T.lte(n)` on numbers               | `T.min(n)`, `T.max(n)`         |
| `T.nonnegative()`, `T.nonpositive()` on numbers | `T.min(0)`, `T.max(0)`         |
| `T.nonempty()` on strings or arrays             | `T.min(1)`                     |
| `T.array()`                                     | `z.array(T)`                   |
| `z.optional(T)`, `z.nullable(T)`                | `T.optional()`, `T.nullable()` |
| `z.nullish(T)`, `T.nullish()`                   | `T.nullable().optional()`      |
| `A.or(B)`                                       | `z.union([A, B])`              |
| `z.object({ ... }).strict()`                    | `z.strictObject({ ... })`      |

Chaining `.or()` preserves grouping and branch order. Each call creates a two-branch union. Limits apply to each union and to the depth and total size of the definition.

A missing object field can be optional or have a default. The compiler checks each scalar default against its inner schema. Explicit `null` still needs a schema that accepts it. An explicit `undefined`, including at the root, falls outside the JSON input contract.

Computed properties, duplicate or shorthand fields, spreads, sparse arrays, optional chains, free variables, arbitrary calls, functions, regular expressions, coercions, and transforms are unsupported. Declared object fields cannot shadow properties of `Object.prototype`. The keys `__proto__`, `constructor`, and `prototype` are prohibited throughout definitions and documents.

## Inspecting and exchanging ESTree

`parseSchema(source, limits?)` returns a `ParsedSchema` with the original source, its checked expression tree, the normalized definition, and the compiled validator. `parsed.definition` and `parsed.compiled.definition` share one frozen `SchemaDefinitionSnapshot`. Use `ast.loc` to locate calls in the editor. Lines start at one and columns at zero. The tree retains the original method names and literal spellings. Keep the source for whitespace and comments.

```ts
import { compileSchemaAst, parseSchema } from '@pure-expr/zod'

const parsed = parseSchema('z.object({ name: z.string().min(2).min(1) })')
parsed.ast.callee.property.name // 'object'

parsed.compiled.validate({ name: 'Ada' }) // true
const normalized = parsed.compiled.toESTree()
normalized.callee.property.name // 'strictObject'
compileSchemaAst(normalized).parse({ name: 'Ada' }) // { name: 'Ada' }
```

Use `parsed.compiled` directly for the original expression. Editing `parsed.ast` leaves this validator unchanged. Call `compileSchemaAst(parsed.ast, limits)` after editing to check the new tree with your application's limits.

`compileSchemaAst(ast, limits?)` accepts a single ESTree expression from `pure-expr`, another parser, or JSON. Extract the expression from any surrounding program first. The reader checks own data fields, counts syntax nodes and nesting, then applies the same call allowlist and definition checks as the source path. It ignores parser metadata such as `raw`, `loc`, and parent links. The host must bound the original source or serialized input before parsing it.

Both trees use the exported `SchemaExpression` type, a subset of ESTree `CallExpression`. Each `toESTree()` call creates a fresh tree from the checked definition. Objects use `z.strictObject`, repeated bounds collapse to their tightest range, and string keys are literals. The output omits locations, raw token text, and comments. Print this tree for native Zod code generation. Replaying the original `z.object` call in Zod would change unknown-field handling.

## Exporting JSON Schema

```ts
import { compileSchema } from '@pure-expr/zod'

const account = compileSchema('z.object({ name: z.string(), active: z.boolean().default(true) })')
account.toJSONSchema({ io: 'input' }).required // ['name']
account.toJSONSchema({ io: 'output' }).required // ['name', 'active']
```

`toJSONSchema()` delegates to Zod and defaults to the output schema in Draft 2020-12. Pass trusted [Zod conversion options](https://zod.dev/json-schema) to change the direction or target. Empty tuples keep `maxItems: 0` and omit invalid empty schema lists, including `prefixItems: []` in Draft 2020-12. A caller-supplied `override` runs after this correction.

JSON Schema describes the data shape. A `default` annotation does not fill a missing field, and the export does not carry the host's JSON preflight or budgets. For example, the input schema for `z.tuple([z.string().optional(), z.boolean().default(true)])` permits `[]`. Native Zod produces `[undefined, true]`, which fails the package's output check. Save `definition` to restore the validation behavior.

## Generating TypeScript in an external build

The [example generator](https://github.com/billstark001/pure-expr/blob/main/examples/zod-types/generate.mjs) uses `astring` in the consuming project. It prints `compiled.toESTree()` as the initializer of a named schema in a TypeScript module. The generated module imports only Zod.

```ts
import { z } from 'zod'

export const UserSchema = z.strictObject({
  name: z.string().min(1),
  nickname: z.string().optional(),
  role: z.enum(['editor', 'viewer']).default('viewer'),
})
export type UserInput = z.input<typeof UserSchema>
export type User = z.output<typeof UserSchema>
```

TypeScript sees the literal enum and the default in the generated file. `UserInput` permits an omitted role, while `User` requires the role after parsing. The original runtime call to `compiled.toZod()` has the broad type `z.ZodType`. Passing that value to `z.infer` cannot recover field types from a string supplied at runtime.

Keep module identifiers and imports under application control. Regenerate the module when the definition changes. A consumer that only needs the types can use `import type`. A consumer that calls the generated validator needs Zod at runtime. To publish expanded type aliases or render annotated protocol documentation, use a separate build tool that owns names, references and comments. Use the compiled package methods for the additional document checks.

## Saving a definition

The compiled `definition` is a frozen snapshot. Save that value as JSON or construct a definition directly using the exported TypeScript type. Compilation copies the definition and checks the same grammar and constraints on both paths. Limits belong to the host and are supplied again when loading a definition.

```ts
import { compileSchema, type SchemaDefinition } from '@pure-expr/zod'

const definition: SchemaDefinition = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1 },
    age: { type: 'optional', inner: { type: 'number', integer: true, min: 0 } },
  },
}

const user = compileSchema(definition)
const copy = compileSchema(JSON.parse(JSON.stringify(user.definition)))
copy.parse({ name: 'Grace' }) // { name: 'Grace' }
```

The format describes this prototype's grammar. It does not implement the JSON Schema standard. Keep the original expression separately if an editor needs comments or formatting.

## Errors and integration

- `parseSchema`, `compileSchema`, and `compileSchemaAst` throw `SchemaError` for invalid expressions or definitions. Use `code` (a `SchemaErrorCode`) for programmatic handling. The original parser or Zod error is available as `cause` when applicable.
- `path` identifies a failing node or property in the normalized definition where available. `loc` points to a source token or the enclosing expression, using ESTree coordinates. Saved definitions and external ASTs supply no trusted source locations.
- `safeParse(value)` returns a Zod result. Check `success` and read `data` or `error.issues`. Schema failures include field paths. JSON and budget failures use a custom issue at the root.
- `parse(value)` performs the same checks and throws a Zod error on failure.
- `toZod()` returns the native Zod schema for trusted integrations. Direct calls on that schema bypass the package's JSON preflight and document budgets. The result of a runtime-defined schema has TypeScript type `unknown`.

| Schema error code                                                 | Meaning                                                                                                  |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `invalid_syntax`, `invalid_ast`                                   | The source parser or external tree reader rejected the expression.                                       |
| `invalid_expression`                                              | A call, receiver or argument falls outside the schema language.                                          |
| `invalid_definition`                                              | The definition failed its JSON or structural checks.                                                     |
| `invalid_bounds`, `invalid_default`                               | Constraints contradict one another or a fallback fails its inner schema.                                 |
| `duplicate_enum_value`, `invalid_discriminator`, `reserved_field` | An enum, union tag or object field is invalid.                                                           |
| `limit_exceeded`                                                  | A schema exceeds a configured compilation limit. Document limits are reported by the validation methods. |

```ts
import { compileSchema, SchemaError } from '@pure-expr/zod'

try {
  compileSchema('z.object({ age: z.int().nonnegative().default(-1) })')
} catch (error) {
  if (!(error instanceof SchemaError)) throw error
  error.code // 'invalid_default'
  error.path // ['properties', 'age']
  error.loc?.start // { line: 1, column: 16 }
}
```

## Limits and input boundary

Pass overrides as the second argument, for example `compileSchema(source, { maxInputNodes: 500 })`. The package exports `defaultSchemaLimits` and the `SchemaLimits` type. Unknown keys and invalid values throw `RangeError`. Omit a key to use its default. Explicit `undefined` is invalid. All limits must be non-negative safe integers.

| Option                |   Default | Count                                                                                                             |
| --------------------- | --------: | ----------------------------------------------------------------------------------------------------------------- |
| `maxSourceLength`     |    16,384 | UTF-16 code units in the expression before tokenization.                                                          |
| `maxDefinitionLength` |    65,536 | Combined length of strings and keys in the definition. Also caps each external AST identifier and string literal. |
| `maxDefinitionNodes`  |     4,096 | JSON values in a supplied or lowered definition, including containers.                                            |
| `maxDefinitionDepth`  |        64 | Depth of a definition, counting the root as one and capped at 128.                                                |
| `maxAstNodes`         |     4,096 | Nodes in the source expression tree or an external ESTree.                                                        |
| `maxAstDepth`         |        64 | Depth of the expression tree, counting the root as one and capped at 128.                                         |
| `maxObjectProperties` |       128 | Fields per object shape.                                                                                          |
| `maxUnionOptions`     |        16 | Branches per union, including discriminated unions.                                                               |
| `maxInputDepth`       |        32 | Document depth, counting the root as one.                                                                         |
| `maxInputNodes`       |     4,096 | Document values, including the root and every container.                                                          |
| `maxInputLength`      | 1,000,000 | Combined UTF-16 length of document strings and object keys.                                                       |

The two sets of limits are independent. For example, `{ type: 'string' }` contains two JSON values, while `z.string()` has four ESTree nodes. Loading a saved definition checks only the definition and schema constraints. Compiling source or an external AST checks the tree and its lowered definition. A round trip through `toESTree()` requires the printed tree to fit the receiving AST limits. If you previously customized `maxAstNodes` or `maxAstDepth` to restrict saved definitions, also set the corresponding `maxDefinitionNodes` or `maxDefinitionDepth`.

Use plain JSON data with finite numbers, dense arrays and plain or null-prototype objects. The preflight inspects own data descriptors and rejects accessors, symbol keys, hidden properties, and cycles. Shared subtrees count on each occurrence. Schemas with defaults also check the resulting document against the JSON and input limits.

Pass data from a bounded JSON decoder. JavaScript Proxies are unsupported because even property inspection can invoke traps. Enforce request size limits before decoding. These structural budgets do not guarantee a wall-clock or memory limit on Zod validation, especially when many union branches fail. The application is responsible for authorization, storage, and any changes to existing documents.
