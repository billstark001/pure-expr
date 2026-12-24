# Schemas and validation

Use `compileSchema(input, options?)` once per definition. It accepts a string containing one complete expression or a `SchemaDefinition` object. The returned `CompiledSchema` can validate many documents synchronously. The application supplies scope and limits in the same options object.

| Method             | Use it when you need                                   |
| ------------------ | ------------------------------------------------------ |
| `validate(value)`  | A boolean indicating whether the document is accepted. |
| `safeParse(value)` | Parsed data with defaults or a Zod error with issues.  |
| `parse(value)`     | Parsed data with defaults and an exception on failure. |

All three check JSON input and enforce the same budgets. `validate` uses Zod's boolean validator when possible. Defaults, prefaults and exhaustive records can add values to the output, so those schemas use `safeParse` and check the resulting document too. Use `safeParse` directly when you need the data or errors.

## Schema language

The compiler reads ESTree from `pure-expr` and maps the allowed constructors and methods to Zod. The expression evaluator receives JSON constants or callback data. It never receives the `z` namespace, a live schema or arbitrary functions.

Pass one expression with an optional [scope](#scope-and-reusable-schemas) or a saved definition. Imports, declarations and existing Zod instances fall outside the language. Within the supported subset, Zod determines the parsing behavior, diagnostic order and object composition rules.

| Syntax                                              | Meaning                                                                                                         |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `z.string()`                                        | A string, optionally bounded with `.min(n)`, `.max(n)`, or `.length(n)`.                                        |
| `z.number()`                                        | A finite number. Supports `.min(n)`, `.max(n)`, `.positive()`, and `.int()` for safe integers.                  |
| `z.boolean()`, `z.null()`                           | A boolean or the literal null value, respectively.                                                              |
| `z.literal(value)`                                  | Match a JSON scalar or one of a nonempty list of scalars.                                                       |
| `z.enum(["a", "b"])`                                | Match a string from the supplied array. Zod handles duplicates and empty enums.                                 |
| `z.object({ name: z.string() })`                    | Strip unknown keys from parsed output. Use `z.object()` for an empty shape.                                     |
| `z.strictObject({ ... })`, `z.looseObject({ ... })` | Reject or retain unknown keys, respectively. Each nested object has its own policy.                             |
| `z.array(item)`                                     | A homogeneous array, optionally bounded with `.min(n)`, `.max(n)`, or `.length(n)`.                             |
| `z.tuple([first, second])`                          | A fixed list of item schemas.                                                                                   |
| `z.record(key, value)`                              | Use string, number, string enum or string/number literal keys. Zod checks all keys of a finite enum or literal. |
| `z.union([a, b])`                                   | One or more alternatives, tried in order.                                                                       |
| `z.discriminatedUnion("kind", [a, b])`              | One or more object or tagged union branches with tags that Zod can distinguish.                                 |

Length bounds are non-negative safe integers. Each check runs in order. For example, `.min(1).min(2)` can produce two issues. Only an explicit `.length(2)` sets the exact-length flag. Contradictory checks can describe a schema that accepts no inputs. Use `z.int()` or `z.number().int()` for safe integers. Type-specific methods can follow a refinement on the same type.

### Additional spellings

The following expressions normalize to the same saved definitions and ESTree output as their equivalents. In this table `T`, `A` and `B` stand for complete schema expressions.

| Accepted syntax                                 | Equivalent expression          |
| ----------------------------------------------- | ------------------------------ |
| `T.passthrough()` on objects                    | `T.loose()`                    |
| `T.gte(n)`, `T.lte(n)` on numbers               | `T.min(n)`, `T.max(n)`         |
| `T.nonnegative()`, `T.nonpositive()` on numbers | `T.min(0)`, `T.max(0)`         |
| `T.nonempty()` on strings or arrays             | `T.min(1)`                     |
| `T.array()`                                     | `z.array(T)`                   |
| `z.optional(T)`, `z.nullable(T)`                | `T.optional()`, `T.nullable()` |
| `z.nullish(T)`, `T.nullish()`                   | `T.nullable().optional()`      |
| `A.or(B)`                                       | `z.union([A, B])`              |

Chaining `.or()` preserves grouping and branch order. Each call creates a two-branch union. Limits apply to each union and to the depth and total size of the definition.

### Scope and reusable schemas

Pass the same `SchemaOptions` object to `compileSchema`, `parseSchema` and `compileSchemaAst`. Set `scope.schemas` to named expressions or saved definitions and `scope.values` to JSON constants. Both maps are optional. A bare identifier such as `Row` can be the entire expression.

```ts
import { compileSchema, compileSchemaAst, parseSchema, type SchemaScope } from '@pure-expr/zod'

const scope: SchemaScope = {
  schemas: {
    Row: 'z.object({ position: Point.default(CENTER), language: z.enum(LANGUAGES) })',
    Point: 'z.object({ x: Coordinate, y: Coordinate })',
    Coordinate: { type: 'number', min: 0, max: 100 },
  },
  values: { CENTER: { x: 50, y: 50 }, LANGUAGES: ['en', 'zh'] },
}

const parsed = parseSchema('Row', { scope })
const row = compileSchemaAst(parsed.ast, { scope })
row.parse({ language: 'zh' }) // { position: { x: 50, y: 50 }, language: 'zh' }

const restored = compileSchema(JSON.parse(JSON.stringify(row.definition)))
const regenerated = compileSchemaAst(row.toESTree())
restored.validate({ language: 'en' }) // true
regenerated.validate({ language: 'fr' }) // false
```

The compiler resolves reachable named schemas once per compilation, including forward references. Unknown names, conflicting names, reachable cycles and using a constant as a schema (or vice versa) are errors. Names must be simple `pure-expr` binding identifiers. The compiler reserves `z` and unsafe keys. The evaluator also blocks global names such as `process`. The scope is checked as data, so it cannot contain factories, native Zod instances or accessors. Unreferenced source strings are never parsed.

Static arguments can use expressions such as `.min(CONFIG.minimum + 1)`, `.default([DEFAULT_NAME])` or `z.literal(1 << BIT)`. A read-only `pure-expr` evaluator resolves own data fields and evaluates operators, conditionals and templates once during compilation. The result must fit the JSON and definition limits. Calls, assignments and function values are disabled. Constructors and object shapes still use the static schema grammar.

The original AST keeps identifiers. The snapshot and `toESTree()` inline their bindings, including values used in callbacks. Recompiling a saved definition never resolves free names. Recompile the source against a changed scope to pick up changes. Only supply values that the schema author may read and that you are willing to include in exported data.

### Object composition and annotations

| Operation                                          | Result                                                                                         |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `Base.extend({ age: z.int() })`                    | Add or replace fields.                                                                         |
| `Base.safeExtend({ age: z.int() })`                | Add or replace fields while retaining refinements.                                             |
| `Base.pick({ name: true })`                        | Keep selected fields.                                                                          |
| `Base.omit({ name: true })`                        | Remove selected fields.                                                                        |
| `Base.partial()`, `Base.partial({ name: true })`   | Wrap all or selected fields in `.optional()`. Existing defaults can still fill omitted fields. |
| `Base.required()`, `Base.required({ name: true })` | Require all or selected fields.                                                                |
| `Base.strict()`, `Base.strip()`, `Base.loose()`    | Reject, remove or retain unknown keys.                                                         |

Use a boolean mask or a JSON constant for selections. Every key must exist. Use `true` for selected fields. The native `.pick()` uses mask order. Zod rejects `.pick()`, `.omit()` and `.partial()` on refined objects. On those objects, `.extend()` can add fields and `.safeExtend()` can also replace fields. TypeScript checks the assignability of replacements in a typed Zod module. Runtime schema compilation has no TypeScript type information.

The definition and canonical ESTree retain these calls in order. Zod creates a new schema during composition, which can drop top-level metadata. Attach metadata to the final schema when it must appear on the result.

Use `.describe(text)` or `.meta({ title: "Point", widget: "map", "x-ui": { zoom: 3 } })`. Repeated metadata calls merge shallowly and the last description wins. Allowed fields are strings (`title`, `description`, `widget`, `label`, `placeholder`, `help`, `group`), booleans (`readOnly`, `writeOnly`, `deprecated`), a number (`order`), a JSON array (`examples`) and JSON values under extension keys matching `^x-[a-zA-Z0-9_-]+$`. These are annotations. For example, the application enforces read-only behavior. Zod copies metadata into JSON Schema, so the grammar excludes IDs, references and schema keywords such as `type` and `required`.

### Defaults

Zod distinguishes `.default(value)` from `.prefault(value)`. A default is already output and bypasses the inner parser. A prefault is input to that parser. Choose a prefault to enforce constraints, strip unknown fields or apply nested defaults to the fallback. For example, `z.string().min(1).default("")` returns an empty string for an omitted field. The corresponding `.prefault("")` fails validation.

```ts
import { compileSchema } from '@pure-expr/zod'

const row = compileSchema(
  'z.object({ direct: Settings.default({}), checked: Settings.prefault({}) })',
  { scope: { schemas: { Settings: 'z.object({ enabled: z.boolean().default(true) })' } } },
)
row.parse({}) // { direct: {}, checked: { enabled: true } }
```

The compiler checks both fallbacks for JSON safety. It leaves their contents unchanged. Explicit `null` needs a schema that accepts it. Explicit `undefined`, including at the root, falls outside the JSON input contract.

Each use of a compound fallback gets a deep copy. This isolation is stronger than Zod's shallow copy of a literal fallback. The canonical tree emits a factory such as `.default(() => ({ tags: [] }))` to preserve it in generated code. Zero-parameter default factories are restricted to constant expressions. The compiler reads their bodies as data and evaluates them once.

### Custom errors and refinements

```ts
import { compileSchema } from '@pure-expr/zod'

const booking = compileSchema(
  `z.object({
    label: z.string("Label required").min(MIN, { error: i => "At least " + i.minimum }),
    start: z.int(),
    end: z.int()
  }).refine(b => b.end >= b.start, { error: "End precedes start", path: ["end"] })`,
  { scope: { values: { MIN: 3 } } },
)
const result = booking.safeParse({ label: 'x', start: 5, end: 2 })
if (!result.success) {
  result.error.issues.map((i) => i.message) // ['At least 3', 'End precedes start']
  result.error.issues[1].path // ['end']
}
```

Value constructors and bounds accept a final message string or an options object with `error` (alias `message`). Put dynamic messages inside `{ error: issue => ... }`. A bare arrow is rejected as a message argument. For example, ``.min(2, { error: i => `At least ${i.minimum}` })`` can use a template literal. The diagnostic parameter exposes only `code`, `origin`, `expected`, `minimum`, `maximum`, `inclusive`, `exact` and `format` when present. The evaluator receives no raw input or Zod instance. A static message over the configured length fails compilation. An exception, step limit, non-string result or excessive length in a dynamic message falls back to Zod's normal diagnostics.

`.refine(predicate, options?)` tests the parsed value using JavaScript truthiness, so `r => r.first || r.second` accepts either nonempty string. Evaluation errors and exhausted steps fail the check. The optional `path` is relative to the current value and contains field names or non-negative safe integer indices. Guard optional intermediate fields with an expression such as `r => r.details === undefined || r.details.active`. Use `{ abort: true }` on a check or refinement to stop later checks on failure.

Both kinds of callbacks accept zero or one simple parameter and an expression body. They can use scalars, `undefined`, static own fields, scalar constants (including `CONFIG.min`), template strings, conditionals, `!`, unary signs, `typeof`, `+ - * / % **`, bitwise operations, `void`, comparisons, equality, `&&`, `||` and `??`. Calls, assignments, destructuring, nested functions, dynamic keys and implicit string or numeric conversion of containers are disabled. Callbacks are checked again when loading saved definitions and run through the restricted `pure-expr` evaluator.

Schema shapes and options require explicit, unique field names. The grammar excludes spreads, sparse arrays, optional chains, arbitrary calls, regular expressions, coercion schemas and transforms. Declared object fields cannot shadow properties of `Object.prototype`. The keys `__proto__`, `constructor` and `prototype` are prohibited throughout definitions and documents.

## Inspecting and exchanging ESTree

`parseSchema(source, options?)` returns a `ParsedSchema` with the original source, its checked expression tree, the normalized definition, and the compiled validator. `parsed.definition` and `parsed.compiled.definition` share one frozen `SchemaDefinitionSnapshot`. Use `ast.loc` to locate calls in the editor. Lines start at one and columns at zero. The tree retains the original method names and literal spellings. Keep the source for whitespace and comments.

```ts
import { compileSchemaAst, parseSchema } from '@pure-expr/zod'

const parsed = parseSchema('z.object({ name: z.string().min(2).min(1) })')
parsed.ast.callee.property.name // 'object'

parsed.compiled.validate({ name: 'Ada' }) // true
const normalized = parsed.compiled.toESTree()
normalized.callee.property.name // 'object'
compileSchemaAst(normalized).parse({ name: 'Ada' }) // { name: 'Ada' }
```

Use `parsed.compiled` directly for the original expression. Editing `parsed.ast` leaves this validator unchanged. Call `compileSchemaAst(parsed.ast, options)` after editing to check the new tree with your application's limits.

`compileSchemaAst(ast, options?)` accepts a single ESTree expression from `pure-expr`, another parser, or JSON. Extract the expression from any surrounding program first. The reader checks own data fields, counts syntax nodes and nesting, then applies the same call allowlist and definition checks as the source path. It ignores parser metadata such as `raw`, `loc`, and parent links. The host must bound the original source or serialized input before parsing it.

The original tree can be an ESTree `Identifier` when a scope is supplied. Normalized trees always use the exported `SchemaExpression` type, a subset of ESTree `CallExpression`. Each `toESTree()` call creates a fresh tree from the checked definition. Object constructors keep their unknown-key policy, checks retain their order and messages, and string keys are literals. The output omits locations, original raw token text and comments. Template escapes are reconstructed from the cooked text. Print this tree for native Zod code generation.

## Exporting JSON Schema

```ts
import { compileSchema } from '@pure-expr/zod'

const account = compileSchema('z.object({ name: z.string(), active: z.boolean().default(true) })')
account.toJSONSchema({ io: 'input' }).required // ['name']
account.toJSONSchema({ io: 'output' }).required // ['name', 'active']
```

`toJSONSchema()` delegates to Zod and defaults to the output schema in Draft 2020-12. Pass trusted [Zod conversion options](https://zod.dev/json-schema) to change the direction or target. Empty tuples keep `maxItems: 0` and omit invalid empty schema lists, including `prefixItems: []` in Draft 2020-12. A caller-supplied `override` runs after this correction.

JSON Schema describes the data shape and includes permitted metadata. It cannot carry refinement predicates or custom error messages. A `default` annotation does not fill a missing field, and the export does not carry the host's JSON preflight or budgets. For example, the input schema for `z.tuple([z.string().optional(), z.boolean().default(true)])` permits `[]`. Native Zod produces `[undefined, true]`, which fails the package's output check. Save `definition` to restore the validation behavior.

## Generating TypeScript in an external build

The [example generator](https://github.com/billstark001/pure-expr/blob/main/examples/zod-types/generate.mjs) uses `astring` in the consuming project. It prints `compiled.toESTree()` as the initializer of a named schema in a TypeScript module. The generated module imports only Zod.

```ts
import { z } from 'zod'

export const UserSchema = z
  .strictObject({
    name: z.string().min(1, { error: (issue) => 'Minimum length ' + issue.minimum }),
    nickname: z.string().optional(),
  })
  .extend({
    role: z.enum(['editor', 'viewer']).default('viewer'),
  })
export type UserInput = z.input<typeof UserSchema>
export type User = z.output<typeof UserSchema>
```

TypeScript sees the literal enum and the default in the generated file. `UserInput` permits an omitted role, while `User` requires the role after parsing. The original runtime call to `compiled.toZod()` has the broad type `z.ZodType`. Passing that value to `z.infer` cannot recover field types from a string supplied at runtime.

Keep module identifiers and imports under application control. Regenerate the module when the definition changes. A consumer that only needs the types can use `import type`. A consumer that calls the generated validator needs Zod at runtime. To publish expanded type aliases or render annotated protocol documentation, use a separate build tool that owns names, references and comments. Printed callbacks run as native JavaScript. They lack the evaluator's step and message limits, property policy and exception handling. Use typed field paths and guard optional fields in code intended for a native module. Use the compiled package methods for untrusted documents and to retain the callback policy.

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

The snapshot stores constraints in an ordered `checks` array. Compact fields on manually written definitions (`min`, `max`, `positive`, `minLength`, `maxLength`) expand before explicit checks. The `integer` flag selects `z.int()`. Object constructors are saved as `object`, `strictObject` or `looseObject`. Earlier prototype snapshots that used `object` for strict shapes must use `strictObject` to retain that policy. Regenerate from original source if earlier normalization removed repeated checks. A `refine` node wraps `inner` and carries a `predicate` and optional `path` and `error`. Callback values are normalized, serializable ESTree arrows. The format describes the package's schema grammar. It does not implement the JSON Schema standard. Keep the original expression separately if an editor needs comments or formatting.

## Errors and integration

- `parseSchema`, `compileSchema`, and `compileSchemaAst` throw `SchemaError` for invalid expressions or definitions. Use `code` (a `SchemaErrorCode`) for programmatic handling. The original parser or Zod error is available as `cause` when applicable.
- `path` identifies a failing node or property in the normalized definition where available. `loc` points to a source token or the enclosing expression, using ESTree coordinates. Saved definitions and external ASTs supply no trusted source locations.
- `safeParse(value)` returns a Zod result. Check `success` and read `data` or `error.issues`. Schema failures include field paths. JSON and budget failures use a custom issue at the root.
- `parse(value)` performs the same checks and throws a Zod error on failure.
- `toZod()` returns the native Zod schema for trusted integrations. Direct calls on that schema bypass the package's JSON preflight and document budgets. The result of a runtime-defined schema has TypeScript type `unknown`.

| Schema error code                         | Meaning                                                                                                  |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `invalid_syntax`, `invalid_ast`           | The source parser or external tree reader rejected the expression.                                       |
| `invalid_expression`                      | A call, receiver or argument falls outside the schema language.                                          |
| `invalid_scope`                           | The scope, name, binding kind or dependency graph is invalid.                                            |
| `invalid_callback`                        | An error expression or predicate violates the callback policy.                                           |
| `invalid_definition`                      | The definition failed its JSON or structural checks.                                                     |
| `invalid_discriminator`, `reserved_field` | A union tag or object field is invalid.                                                                  |
| `limit_exceeded`                          | A schema exceeds a configured compilation limit. Document limits are reported by the validation methods. |

```ts
import { compileSchema, SchemaError } from '@pure-expr/zod'

try {
  compileSchema('z.object({ age: z.object({}).pick({ missing: true }) })')
} catch (error) {
  if (!(error instanceof SchemaError)) throw error
  error.code // 'invalid_definition'
  error.path // ['properties', 'age']
  error.loc?.start // { line: 1, column: 16 }
}
```

## Limits and input boundary

Pass overrides as the second argument, for example `compileSchema(source, { maxInputNodes: 500 })`. The package exports `defaultSchemaLimits`, `SchemaLimits` and `SchemaOptions` (partial limits plus optional `scope`). Unknown keys and invalid values throw `RangeError`. Omit a key to use its default. Explicit `undefined` is invalid for a numeric limit. All limits must be non-negative safe integers.

| Option                |   Default | Count                                                                                                             |
| --------------------- | --------: | ----------------------------------------------------------------------------------------------------------------- |
| `maxCallbackSteps`    |       256 | Evaluation steps per invocation of an error or refinement expression.                                             |
| `maxMessageLength`    |     1,024 | UTF-16 code units per custom message.                                                                             |
| `maxSourceLength`     |    16,384 | UTF-16 code units in the expression before tokenization.                                                          |
| `maxDefinitionLength` |    65,536 | Combined length of strings and keys in the definition. Also caps each external AST identifier and string literal. |
| `maxDefinitionNodes`  |     4,096 | JSON values in a supplied or lowered definition, including containers.                                            |
| `maxDefinitionDepth`  |        64 | Depth of a definition, counting the root as one and capped at 128.                                                |
| `maxAstNodes`         |     4,096 | Nodes in the source expression tree or an external ESTree.                                                        |
| `maxAstDepth`         |        64 | Depth of the expression tree, counting the root as one and capped at 128.                                         |
| `maxObjectProperties` |       128 | Properties per source or ESTree object literal and fields per schema shape, including composed shapes.            |
| `maxUnionOptions`     |        16 | Branches per union, including discriminated unions.                                                               |
| `maxInputDepth`       |        32 | Document depth, counting the root as one.                                                                         |
| `maxInputNodes`       |     4,096 | Document values, including the root and every container.                                                          |
| `maxInputLength`      | 1,000,000 | Combined UTF-16 length of document strings and object keys.                                                       |

The root expression and the combined source of all reached named schemas each have a `maxSourceLength` budget. Each source is parsed under the AST limits. Each constant expression evaluated at compile time has a separate budget of `2 × maxAstNodes` evaluation steps. The scope envelope is checked before lookup, allowing the two map levels in addition to the definition depth and node budgets and a combined source and definition text budget. Reference chains count toward `maxDefinitionDepth`. Each use of a schema or constant consumes its normalized node and text size from a shared reference budget (`maxDefinitionNodes` and `maxDefinitionLength`), including repeated and later discarded fields. The final expanded snapshot must independently fit the definition limits.

Compound defaults and prefaults have an aggregate copy budget per validation (input nodes and length). Copies in attempted union branches count too. This bounds allocation before the final JSON check.

AST and definition limits are independent. For example, `{ type: 'string' }` contains two JSON values, while `z.string()` has four ESTree nodes. Loading a saved definition checks only the definition and schema constraints. Compiling source or an external AST checks the tree and its lowered definition. A round trip through `toESTree()` requires the printed tree to fit the receiving AST limits. If you previously customized `maxAstNodes` or `maxAstDepth` to restrict saved definitions, also set the corresponding `maxDefinitionNodes` or `maxDefinitionDepth`.

Use plain JSON data with finite numbers, dense arrays and plain or null-prototype objects. The preflight inspects own data descriptors and rejects accessors, symbol keys, hidden properties, and cycles. Shared subtrees count on each occurrence. Schemas with defaults, prefaults or exhaustive records also check the resulting document against the JSON and input limits.

Pass data from a bounded JSON decoder. JavaScript Proxies are unsupported because even property inspection can invoke traps. Enforce request size limits before decoding. These structural budgets do not guarantee a wall-clock or memory limit on Zod validation, especially when many union branches fail. The application is responsible for authorization, storage, and any changes to existing documents.
