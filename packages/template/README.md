# @pure-expr/template

Parse, compile, and render text templates using [pure-expr](https://github.com/billstark001/pure-expr/tree/main/packages/pure-expr) expressions. The package ships ESM, CommonJS, and TypeScript declarations.

## Install

```sh
pnpm add @pure-expr/template
```

The package depends on `pure-expr`. If you previously imported template helpers or their types from `pure-expr` or `pure-expr/template`, change those imports to `@pure-expr/template`.

## Basic Usage

```ts
import { compileTemplate, renderTemplate } from '@pure-expr/template';

const result = renderTemplate('Hello {{ user.name }}!', {
  user: { name: 'Grace' },
});
// { output: 'Hello Grace!', errors: [] }

const greeting = compileTemplate('Hi {{ name }}!');
greeting.render({ name: 'Ada' }); // { output: 'Hi Ada!', errors: [] }
greeting.render({ name: 'Linus' }); // { output: 'Hi Linus!', errors: [] }
```

Check `errors` before using the output. Rendering can return partial text if a placeholder fails. Expressions are read-only by default, and function calls require permission.

## Documentation

- [Templates](docs/templates.md) covers interpolation, compilation, rendering, and limits.
- [Evaluation and safety](https://github.com/billstark001/pure-expr/blob/main/packages/pure-expr/docs/evaluation-and-safety.md) covers the expression engine's permissions and runtime limits.
- [Changelog](CHANGELOG.md)

## License

[MIT](LICENSE)
