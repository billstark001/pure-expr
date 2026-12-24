import { generate } from 'astring'
import { parseExpression } from 'pure-expr'
import { describe, expect, test, vi } from 'vitest'

import {
  compileSchema,
  compileSchemaAst,
  parseSchema,
  type SchemaDefinition,
  SchemaError,
  type SchemaOptions,
} from '../src/index.js'

function roundTrip(source: string, options: SchemaOptions = {}) {
  const parsed = parseSchema(source, options)
  const { compiled, definition } = parsed
  const tree = compiled.toESTree()
  const variants = [
    compiled,
    compileSchemaAst(parsed.ast, options),
    compileSchema(JSON.parse(JSON.stringify(definition))),
    compileSchemaAst(JSON.parse(JSON.stringify(tree))),
    compileSchema(generate(tree)),
  ]
  for (const schema of variants) {
    expect(schema.definition).toStrictEqual(definition)
    expect(schema.toESTree()).toStrictEqual(tree)
    for (const io of ['input', 'output'] as const)
      expect(schema.toJSONSchema({ io })).toStrictEqual(compiled.toJSONSchema({ io }))
  }
  return variants
}

describe('object composition and metadata', () => {
  const scope = {
    schemas: { Base: 'z.strictObject({ id: z.int(), name: z.string(), stale: z.boolean() })' },
    values: {
      MASK: { stale: true },
      META: { title: 'Row', widget: 'row', 'x-ui': { choices: ['a', 'b'] } },
    },
  }

  test('projects a closed object and captures independent, typed annotations', () => {
    const source = `Base.omit(MASK).extend({ id: z.string(), age: z.int() })
      .safeExtend({ title: z.string() }).pick({ id:true, name:true, title:true })
      .partial({ title: true }).meta(META).meta({ readOnly: true }).describe('A row')`
    for (const schema of roundTrip(source, { scope })) {
      const row = { id: 'a', name: 'Ada' }
      expect(schema.parse(row)).toStrictEqual(row)
      expect(schema.validate({ ...row, stale: true })).toBe(false)
      expect(schema.validate({ ...row, id: 5 })).toBe(false)
      expect(schema.validate({ ...row, title: 5 })).toBe(false)
      const annotations = { ...scope.values.META, readOnly: true, description: 'A row' }
      expect(schema.toZod().meta()).toMatchObject(annotations)
      expect(schema.toJSONSchema()).toMatchObject({
        type: 'object',
        additionalProperties: false,
        required: ['id', 'name'],
        ...annotations,
      })
      expect(generate(schema.toESTree())).not.toMatch(/Base|MASK|META/)
    }
    expect(compileSchema('Base.partial()', { scope }).validate({})).toBe(true)
    expect(compileSchema('Base', { scope }).validate({})).toBe(false)
    expect(Object.isFrozen(scope.values.META['x-ui'])).toBe(false)
  })

  test('takes the last description across both annotation methods', () => {
    for (const source of [
      'z.string().describe("old").meta({description:"new"})',
      'z.string().meta({description:"old"}).describe("new")',
    ]) {
      for (const schema of roundTrip(source)) expect(schema.toJSONSchema().description).toBe('new')
    }
  })

  test('retains predicates and rejects overwrites by extend on refined objects', () => {
    const schemas = {
      Range: 'z.object({ start:z.number(), end:z.number() }).refine(r => r.start <= r.end)',
    }
    for (const schema of roundTrip('Range.safeExtend({name:z.string()})', { scope: { schemas } })) {
      expect(schema.validate({ start: 3, end: 5, name: 'x' })).toBe(true)
      expect(schema.validate({ start: 5, end: 3, name: 'x' })).toBe(false)
    }
    for (const chain of ['extend({end:z.int()})', 'omit({start:true})', 'partial()'])
      expect(() => compileSchema('Range.' + chain, { scope: { schemas } })).toThrow(SchemaError)
  })

  test.each([
    'Base.pick({unknown:true})',
    'Base.omit({name:1})',
    'Base.partial(null)',
    'Base.safeExtend({id:2})',
    'z.int().partial()',
    'z.object({toString:z.int()}).pick({})',
    'z.object({a:z.int().length(3)}).omit({a:true})',
    'z.object({a:z.int().default(getValue())}).extend({a:z.string()})',
    'Base.meta({id:"row"})',
    'Base.meta({$ref:"#/bad"})',
    'Base.meta({type:"string"})',
    'Base.meta({title:4})',
    'Base.meta({title:4}).meta({title:"ok"})',
    'Base.meta({unknown:true})',
    'Base.meta({required:[]})',
    'Base.meta({widget:()=>0})',
  ])('rejects unsafe projections and annotations in %s', (source) => {
    expect(() => compileSchema(source, { scope })).toThrow(SchemaError)
    expect(() => compileSchemaAst(parseExpression(source), { scope })).toThrow(SchemaError)
  })

  test('limits the result of merging individually small shapes', () => {
    expect(() =>
      compileSchema('z.object({a:z.int()}).extend({b:z.int()})', { maxObjectProperties: 1 }),
    ).toThrow('maximum property count')
  })
})

describe('compound defaults', () => {
  test('returns fresh copies of nested literal defaults on every parse', () => {
    const source = `z.object({
      data: z.object({points:z.array(z.object({x:z.int(), tags:z.string().array().default([])}))})
        .default({points:[{x:-3,tags:[]}]}),
      matrix:z.array(z.array(z.int())).default([[1],[2]])
    })`
    const expected = { data: { points: [{ x: -3, tags: [] as string[] }] }, matrix: [[1], [2]] }
    for (const schema of roundTrip(source)) {
      const first = schema.parse({}) as typeof expected
      first.data.points[0].tags.push('changed')
      first.matrix[0][0] = 0
      expect(schema.parse({})).toStrictEqual(expected)
      expect(schema.toZod().parse({})).toStrictEqual(expected)
      expect(schema.toJSONSchema()).toMatchObject({
        properties: { data: { default: expected.data } },
      })
      expect(schema.validate({ matrix: null })).toBe(false)
      expect(generate(schema.toESTree())).toContain('() =>')
    }
  })

  test('checks non-JSON output after parsing a prefault, leaving direct defaults intact', () => {
    const source =
      'z.object({row:z.tuple([z.string().optional(),z.number().default(1)]).default([])})'
    expect(compileSchema(source).parse({})).toEqual({ row: [] })
    expect(compileSchema(source.replace('default([])', 'prefault([])')).validate({})).toBe(false)
  })

  test('bounds expansion per call, including after a failed call', () => {
    const source = 'z.array(z.object({ a:z.int().array().default([1,2,3]) }))'
    const schema = compileSchema(source, { maxInputNodes: 6 })
    const many = [{}, {}, {}]
    expect(schema.safeParse(many).error?.issues[0].message).toContain('copy budget')
    expect(schema.validate(many)).toBe(false)
    expect(schema.parse([{}])).toEqual([{ a: [1, 2, 3] }])
    expect(schema.toZod().parse(many)).toHaveLength(3)
    const large = source + '.prefault([' + Array(16).fill('{}').join(',') + '])'
    expect(
      compileSchema('z.object({rows:' + large + '})', { maxInputNodes: 48 }).validate({}),
    ).toBe(false)
  })

  test.each([
    'z.object({a:z.string()}).default({a:func()})',
    'z.int().array().default([1,NaN])',
    'z.array(z.int()).default(()=>getItems())',
    'z.array(z.int()).prefault(()=>[x=>x])',
  ])('rejects executable or non-JSON defaults in %s', (source) => {
    expect(() => compileSchema(source)).toThrow(SchemaError)
    expect(() => compileSchemaAst(parseExpression(source))).toThrow(SchemaError)
  })
})

describe('ordered errors and predicates', () => {
  test('retains diagnostics in order through all representations', () => {
    const source =
      "z.string('required').min(1, 'empty').min(N, {error: i => PREFIX + i.minimum}).min(4, {message:'four'}).max(5)"
    for (const schema of roundTrip(source, { scope: { values: { N: 3, PREFIX: 'min ' } } })) {
      expect(schema.safeParse(null).error?.issues[0].message).toBe('required')
      expect(schema.safeParse('').error?.issues.map((i) => i.message)).toEqual([
        'empty',
        'min 3',
        'four',
      ])
      expect(schema.toJSONSchema()).toMatchObject({ minLength: 4, maxLength: 5 })
      expect(schema.validate('abcd')).toBe(true)
    }
  })

  test.each([
    ["z.number().int('integer')", 1.2, 'integer'],
    ["z.int().positive('positive')", 0, 'positive'],
    ["z.number().gte(-2, {error:i => 'min ' + i.minimum})", -3, 'min -2'],
    ['z.int().array().nonempty({error:i=>i.code})', [], 'too_small'],
    ['z.string().length(2,{error: i => `need ${i.maximum}`})', 'ABC', 'need 2'],
    ["z.enum(['x'], 'unknown')", 'y', 'unknown'],
    ["z.tuple([], 'tuple')", 0, 'tuple'],
    ["z.record(z.string(),z.int(), 'record')", false, 'record'],
    ["z.union([z.int(),z.string()], 'union')", false, 'union'],
  ] as const)('reports a custom error for %s', (source, input, message) => {
    for (const schema of roundTrip(source))
      expect(schema.safeParse(input).error?.issues[0].message).toEqual(message)
  })

  test('checks nested relations after parsing and preserves a relative issue path', () => {
    const options = { scope: { values: { RULE: { offset: 2 }, PATH: ['end'] } } }
    const source = `z.object({period:z.object({start:z.int(),end:z.int()})
      .refine(r=>r.end >= r.start + RULE.offset,{error:i=>'bad '+i.code,path:PATH})})`
    for (const schema of roundTrip(source, options)) {
      const bad = { period: { start: 5, end: 6 } }
      expect(schema.validate(bad)).toBe(false)
      expect(schema.safeParse(bad).error?.issues).toMatchObject([
        { code: 'custom', message: 'bad custom', path: ['period', 'end'] },
      ])
      expect(schema.validate({ period: { start: 5, end: 7 } })).toBe(true)
      expect(JSON.stringify(schema.toJSONSchema())).not.toMatch(/refine|bad custom|RULE/)
    }
  })

  test('supports refinements in tagged branches without weakening tag checks', () => {
    const source = `z.discriminatedUnion('kind', [
      z.object({kind:z.literal('a'), n:z.int()}).refine(row=>row.n>0,'bad n'),
      z.object({kind:z.literal('b')})
    ], {error:i=>i.code})`
    for (const schema of roundTrip(source)) {
      expect(schema.validate({ kind: 'a', n: 1 })).toBe(true)
      expect(schema.safeParse({ kind: 'a', n: 0 }).error?.issues[0].message).toBe('bad n')
      expect(schema.safeParse({ kind: 'c' }).error?.issues[0].message).toBe('invalid_union')
    }
    expect(() => compileSchema(source.replace("literal('b')", "literal('a')"))).toThrow(
      'Duplicate discriminator',
    )
  })

  test('applies the host limits again to serialized callbacks', () => {
    const result = compileSchema("z.int().refine(x=>x>0,{error:i=>'bad '+i.code})")
    for (const schema of [
      compileSchema(result.definition, { maxCallbackSteps: 0 }),
      compileSchemaAst(result.toESTree(), { maxCallbackSteps: 0 }),
    ]) {
      expect(schema.validate(1)).toBe(false)
      expect(schema.safeParse(1).error?.issues[0].message).toEqual('Invalid input')
    }
    const short = compileSchema(result.definition, { maxMessageLength: 1 })
    expect(short.safeParse(0).error?.issues[0].message).toEqual('Invalid input')
    expect(() => compileSchema("z.int().min(1,'too low')", { maxMessageLength: 2 })).toThrow(
      'maximum length',
    )
  })

  test.each([
    'z.string({error:i=>i.input})',
    'z.int({error:i=>i.inst})',
    'z.string({error:"a",message:"b"})',
    'z.string().min(1,{path:["x"]})',
    'z.int().refine(x=>x>0,{path:["__proto__"]})',
    'z.int().refine(x=>x>0,i=>i.code)',
    'z.string().refine(x=>x.trim())',
    'z.int().min(2, i=>i.code)',
    'z.int().positive({abort:1})',
  ])('rejects %s on source and external AST paths', (source) => {
    expect(() => compileSchema(source)).toThrow(SchemaError)
    expect(() => compileSchemaAst(parseExpression(source))).toThrow(SchemaError)
  })

  test('rechecks untrusted definitions and never invokes getters on options or callbacks', () => {
    const get = vi.fn()
    const bad = Object.defineProperty({}, 'body', { get, enumerable: true })
    const inner = { type: 'number' }
    for (const definition of [
      { ...inner, error: bad },
      { ...inner, error: parseExpression('i=>i.input') },
      { ...inner, meta: { type: 'object' } },
      { ...inner, checks: [{ op: 'length', value: 1, error: 'x' }] },
      { type: 'string', checks: [{ op: 'min', value: -1, error: 'x' }] },
      { type: 'string', checks: [{ op: 'int', error: 'x' }] },
      { type: 'refine', inner, predicate: parseExpression('v=>v >= N') },
      { type: 'refine', inner, predicate: parseExpression('v=>true'), path: ['constructor'] },
    ])
      expect(() =>
        compileSchema(definition as SchemaDefinition, { scope: { values: { N: 1 } } }),
      ).toThrow(SchemaError)
    for (const key of ['scope', 'maxMessageLength'])
      expect(() => compileSchema('z.int()', Object.defineProperty({}, key, { get }))).toThrow(
        RangeError,
      )
    expect(get).not.toHaveBeenCalled()
  })
})

describe('constant evaluation with pure-expr', () => {
  test('folds scoped expressions, templates and field reads once, then retains no free names', () => {
    const options = { scope: { values: { CONFIG: { min: 2, name: 'Ada', base: 3 }, OFFSET: 1 } } }
    const schemas = roundTrip(
      `z.object({
      labels: z.string().array().default(() => [CONFIG.name, \`User \${CONFIG.base}\`]),
      size: z.int().min(CONFIG.min + OFFSET).max(2 ** CONFIG.base)
        .refine(n => (n & 1) === 0, {error: () => "even"})
    })`,
      options,
    )
    options.scope.values.CONFIG.name = 'changed'
    for (const schema of schemas) {
      expect(schema.parse({ size: 4 })).toStrictEqual({ labels: ['Ada', 'User 3'], size: 4 })
      expect(schema.validate({ size: 2 })).toBe(false)
      expect(schema.validate({ size: 10 })).toBe(false)
      expect(schema.safeParse({ size: 3 }).error?.issues[0].message).toBe('even')
      expect(generate(schema.toESTree())).not.toMatch(/CONFIG|OFFSET/)
    }
  })

  test.each([
    'z.int().min(x=1)',
    'z.string().default(CONFIG.constructor)',
    'z.string().default(CONFIG.__proto__)',
    'z.int().default(false ? getValue() : 0)',
    'z.literal(() => 3)',
    'z.literal(2 ** 2048)',
    'z.literal(1n)',
    'z.enum([CONFIG.missing])',
  ])('rejects unsafe or non-JSON data in %s', (source) => {
    const options = { scope: { values: { CONFIG: {}, x: 1 } } }
    expect(() => compileSchema(source, options)).toThrow(SchemaError)
    const tree = parseExpression(source, { allowAssignments: true })
    expect(() => compileSchemaAst(tree, options)).toThrow(SchemaError)
  })
})
