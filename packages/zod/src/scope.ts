import { createBindingStore, isBindingIdentifier } from 'pure-expr'

import { readDefinition } from './definition-input.js'
import {
  checkDefinitionInput,
  type JSONValue,
  type SchemaDefinition,
  SchemaError,
  type SchemaLimits,
} from './definition.js'
import { inspectInput, isUnsafeKey } from './input.js'

/** Names available only while compiling a schema. Saved definitions contain the resolved values. */
export interface SchemaScope {
  readonly schemas?: Readonly<Record<string, string | SchemaDefinition>>
  readonly values?: Readonly<Record<string, JSONValue>>
}

interface Binding {
  kind: keyof SchemaScope
  input: unknown
  definition?: SchemaDefinition
  height: number
  nodes: number
  length: number
}

function invalid(message: string): never {
  throw new SchemaError(message, { code: 'invalid_scope' })
}

function exceeded(message: string): never {
  throw new SchemaError(message, { code: 'limit_exceeded' })
}

export function readBindings(scope: SchemaScope, limits: SchemaLimits) {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope))
    invalid('Expected a schema scope')
  const keys = Object.keys(scope)
  for (const key of keys) {
    if (key !== 'schemas' && key !== 'values') invalid(`Unknown scope option '${key}'`)
  }

  // Inspect data descriptors before reading bindings. Account for the two map
  // levels separately so a single definition can still use its full depth.
  const error = inspectInput(scope, {
    maxInputDepth: limits.maxDefinitionDepth + 2,
    maxInputNodes: limits.maxDefinitionNodes + 1 + keys.length,
    maxInputLength: limits.maxDefinitionLength + limits.maxSourceLength + keys.join('').length,
  })
  if (error?.limit) exceeded(`Invalid schema scope: ${error.message}`)
  if (error) invalid(`Invalid schema scope: ${error.message}`)

  const store = createBindingStore()
  for (const kind of keys as (keyof SchemaScope)[]) {
    const bindings = scope[kind]
    if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings))
      invalid(`Expected a scope.${kind} binding map`)
    for (const [name, input] of Object.entries(bindings)) {
      if (name === 'z' || isUnsafeKey(name) || !isBindingIdentifier(name))
        invalid(`Invalid scope name '${name}'`)
      if (store.has(name)) invalid(`Duplicate scope binding '${name}'`)
      if (
        kind === 'schemas' &&
        typeof input !== 'string' &&
        (!input || typeof input !== 'object' || Array.isArray(input))
      )
        invalid(`Expected schema source or a definition for '${name}'`)
      store.set(name, { kind, input, height: 0, nodes: 0, length: 0 } satisfies Binding)
    }
  }
  return store
}

const emptyScope = {
  schema: (name: string) => invalid(`Unknown schema '${name}'`),
  variables: undefined,
}

/** A compilation-local binding store. Resolve only reached schemas, in dependency order. */
export function createScope(
  scope: SchemaScope | undefined,
  limits: SchemaLimits,
  lowerSource: (source: string) => SchemaDefinition,
) {
  if (scope === undefined) return emptyScope
  const store = readBindings(scope, limits)
  const active: Binding[] = []
  let depth = 0
  let sourceLeft = limits.maxSourceLength
  let nodesLeft = limits.maxDefinitionNodes
  let lengthLeft = limits.maxDefinitionLength

  // Measure each normalized binding once. Charge all uses, including definitions
  // discarded by a later .pick() or .omit() before final grammar checking.
  function charge(binding: Binding) {
    nodesLeft -= binding.nodes
    lengthLeft -= binding.length
    if (nodesLeft < 0) exceeded('Scope references exceed the definition node budget')
    if (lengthLeft < 0) exceeded('Scope references exceed the definition length budget')
  }

  function schema(name: string, nesting = 1): SchemaDefinition {
    const binding = store.get(name) as Binding | undefined
    if (binding?.kind !== 'schemas') invalid(`Unknown schema '${name}'`)
    if (active.includes(binding)) invalid(`Circular schema reference '${name}'`)
    // Include cached dependencies so traversal order cannot change the limit.
    if (depth + nesting + binding.height > limits.maxDefinitionDepth)
      exceeded('Exceeded maximum schema reference depth')
    if (!binding.definition) {
      active.push(binding)
      depth += nesting
      try {
        let input = binding.input
        if (typeof input === 'string') {
          sourceLeft -= input.length
          if (sourceLeft < 0) exceeded('Named schemas exceed the source length budget')
          input = lowerSource(input)
        }
        binding.definition = readDefinition(input, limits)
        checkDefinitionInput(binding.definition, limits, binding)
      } finally {
        depth -= nesting
        active.pop()
      }
    }
    const parent = active.at(-1)
    if (parent) parent.height = Math.max(parent.height, nesting + binding.height)
    charge(binding)
    // Keep distinct source locations for repeated uses of the same binding.
    return { ...binding.definition }
  }

  function value(name: string): JSONValue {
    const binding = store.get(name) as Binding | undefined
    if (binding?.kind !== 'values') invalid(`Unknown constant '${name}'`)
    if (!binding.nodes) checkDefinitionInput(binding.input, limits, binding)
    charge(binding)
    return binding.input as JSONValue
  }

  return { schema, variables: { ...store, get: value } }
}
