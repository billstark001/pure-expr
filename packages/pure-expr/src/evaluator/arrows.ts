import type {
  ArrayPattern,
  ArrowFunctionExpression,
  BindingPattern,
  ExpressionNode,
  Identifier,
} from '../node-types.js'
import {
  createObjectLiteralResult,
  defineLocalBinding,
  getObjectLiteralMode,
  isObjectLike,
} from './context.js'
import { readProperty } from './operations.js'
import { BLOCKED_PROPS } from './security.js'
import { consumeStep } from './state.js'
import {
  type CompiledArrowBinding,
  type CompiledArrowParameterEvaluator,
  type CompiledNodeEvaluator,
  type EvalState,
  type JSCallable,
  JSEvalError,
  PURE_EXPR_ARROW_BRAND,
} from './types.js'

function defineArrowBinding(state: EvalState, name: string, value: unknown): void {
  if (state.kind === 'direct-local') state.locals[name] = value
  else if (state.kind === 'scoped') defineLocalBinding(state.scope, name, value)
  else throw new JSEvalError('Arrow bindings require a local evaluation scope')
}

export function createPureExprArrowFunction(
  invoke: (...args: unknown[]) => unknown,
  expectedArgumentCount: number,
): JSCallable {
  const fn = (...args: unknown[]) => invoke(...args)

  Object.defineProperty(fn, PURE_EXPR_ARROW_BRAND, {
    value: true,
    enumerable: false,
    writable: false,
    configurable: false,
  })

  try {
    Object.defineProperty(fn, 'length', {
      value: expectedArgumentCount,
      enumerable: false,
      writable: false,
      configurable: true,
    })
  } catch {
    // Ignore runtimes that expose non-configurable function length descriptors.
  }

  return fn as JSCallable
}

export function getArrowExpectedArgumentCount(params: BindingPattern[]): number {
  let count = 0
  for (const param of params) {
    if (param.type === 'RestElement' || param.type === 'AssignmentPattern') return count
    count += 1
  }
  return count
}

export function collectArrowBoundNames(params: BindingPattern[]): string[] {
  const names: string[] = []
  for (const param of params) collectBindingNames(param, names)
  return names
}

function collectBindingNames(binding: BindingPattern, names: string[]): void {
  switch (binding.type) {
    case 'Identifier':
      names.push(binding.name)
      return
    case 'AssignmentPattern':
      collectBindingNames(binding.left, names)
      return
    case 'RestElement':
      collectBindingNames(binding.argument, names)
      return
    case 'ArrayPattern':
      for (const element of binding.elements) {
        if (element) collectBindingNames(element, names)
      }
      return
    case 'ObjectPattern':
      for (const property of binding.properties) {
        collectBindingNames(
          property.type === 'RestElement' ? property.argument : property.value,
          names,
        )
      }
      return
  }
}

export function bindCompiledArrowParameters(
  params: CompiledArrowParameterEvaluator[],
  args: unknown[],
  state: EvalState,
): void {
  let argIndex = 0

  for (const param of params) {
    const value = param.rest ? args.slice(argIndex) : args[argIndex]
    if (!param.rest) argIndex += 1
    else argIndex = args.length
    param.bind(value, state)
  }
}

export function compileArrowBinding(
  binding: BindingPattern,
  compileNode: (node: ExpressionNode) => CompiledNodeEvaluator,
): CompiledArrowBinding {
  switch (binding.type) {
    case 'Identifier':
      return (value, state) => {
        defineArrowBinding(state, binding.name, value)
      }

    case 'AssignmentPattern': {
      const left = compileArrowBinding(binding.left, compileNode)
      const right = compileNode(binding.right)
      return (value, state) => left(value === undefined ? right(state) : value, state)
    }

    case 'RestElement':
      return compileArrowBinding(binding.argument, compileNode)

    case 'ArrayPattern': {
      const elements = binding.elements.map((element) =>
        element === null ? null : compileArrowBinding(element, compileNode),
      )
      return (value, state) =>
        bindArrayPattern(binding, value, state, (_, index, item) => elements[index]!(item, state))
    }

    case 'ObjectPattern': {
      const properties = binding.properties
        .filter((property) => property.type === 'Property')
        .map((property) => ({
          node: property,
          key: compileKeyResolver(property.key, property.computed, compileNode),
          bind: compileArrowBinding(property.value, compileNode),
        }))
      const rest = binding.properties.find((property) => property.type === 'RestElement')
      const restName = rest ? getRestIdentifier(rest.argument).name : undefined

      return (value, state) => {
        if (value == null) {
          throw new JSEvalError('Object binding patterns cannot destructure null or undefined')
        }

        const source = Object(value) as Record<string, unknown>
        const excluded = restName ? new Set<string>() : undefined

        for (const property of properties) {
          const key = property.key(state)
          excluded?.add(key)
          property.bind(readProperty(source, key, property.node, state), state)
        }

        if (restName) {
          const restValue = createObjectLiteralResult(getObjectLiteralMode(state.opts))
          for (const key of Object.keys(source)) {
            consumeStep(state, rest!.argument)
            if (excluded!.has(key) || BLOCKED_PROPS.has(key)) continue
            restValue[key] = source[key]
          }
          defineArrowBinding(state, restName, restValue)
        }
      }
    }
  }
}

function compileKeyResolver(
  keyNode: ExpressionNode,
  computed: boolean,
  compileNode: (node: ExpressionNode) => CompiledNodeEvaluator,
): (state: EvalState) => string {
  if (!computed && keyNode.type === 'Identifier') {
    const key = keyNode.name
    return () => key
  }
  if (!computed && keyNode.type === 'Literal') {
    const key = String(keyNode.value)
    return () => key
  }

  const execute = compileNode(keyNode)
  return (state) => String(execute(state))
}

export function bindArrowParameters(
  params: BindingPattern[],
  args: unknown[],
  state: EvalState,
  evalNode: (node: ExpressionNode, state: EvalState) => unknown,
): void {
  let argIndex = 0

  for (const param of params) {
    const rest = param.type === 'RestElement'
    const value = rest ? args.slice(argIndex) : args[argIndex]
    if (!rest) argIndex += 1
    else argIndex = args.length
    bindArrowBinding(param, value, state, evalNode)
  }
}

export function bindArrowBinding(
  binding: BindingPattern,
  value: unknown,
  state: EvalState,
  evalNode: (node: ExpressionNode, state: EvalState) => unknown,
): void {
  switch (binding.type) {
    case 'Identifier':
      defineArrowBinding(state, binding.name, value)
      return

    case 'AssignmentPattern':
      bindArrowBinding(
        binding.left,
        value === undefined ? evalNode(binding.right, state) : value,
        state,
        evalNode,
      )
      return

    case 'RestElement':
      bindArrowBinding(binding.argument, value, state, evalNode)
      return

    case 'ArrayPattern':
      return bindArrayPattern(binding, value, state, (element, _, item) =>
        bindArrowBinding(element, item, state, evalNode),
      )

    case 'ObjectPattern': {
      if (value == null) {
        throw new JSEvalError('Object binding patterns cannot destructure null or undefined')
      }

      const source = Object(value) as Record<string, unknown>
      const rest = binding.properties.find((property) => property.type === 'RestElement')
      const excluded = rest ? new Set<string>() : undefined

      for (const property of binding.properties) {
        if (property.type === 'RestElement') continue
        const key = getBindingKey(property.key, property.computed, state, evalNode)
        excluded?.add(key)
        bindArrowBinding(
          property.value,
          readProperty(source, key, property, state),
          state,
          evalNode,
        )
      }

      if (rest) {
        const restName = getRestIdentifier(rest.argument).name
        const restValue = createObjectLiteralResult(getObjectLiteralMode(state.opts))
        for (const key of Object.keys(source)) {
          consumeStep(state, rest.argument)
          if (excluded!.has(key) || BLOCKED_PROPS.has(key)) continue
          restValue[key] = source[key]
        }
        defineArrowBinding(state, restName, restValue)
      }
      return
    }
  }
}

function bindArrayPattern(
  pattern: ArrayPattern,
  value: unknown,
  state: EvalState,
  bind: (element: BindingPattern, index: number, item: unknown) => void,
): void {
  const method = (value as Record<PropertyKey, unknown> | null)?.[Symbol.iterator]
  if (typeof method !== 'function') {
    throw new JSEvalError('Array binding patterns require an iterable value', pattern)
  }
  const iterator: unknown = Reflect.apply(method, value, [])
  if (!isObjectLike(iterator)) throw new TypeError('Iterator must be an object')
  const next = Reflect.get(iterator, 'next')
  let done = false

  function read(skip = false): unknown {
    if (done) return undefined
    // A failure in next(), done or value ends iteration without IteratorClose.
    done = true
    const result = Reflect.apply(next, iterator, []) as IteratorResult<unknown>
    if (!isObjectLike(result)) throw new TypeError('Iterator result must be an object')
    if (result.done) return undefined
    const item = skip ? undefined : result.value
    done = false
    consumeStep(state, pattern)
    return item
  }

  const close = () => {
    const finish = Reflect.get(iterator, 'return')
    if (finish != null && !isObjectLike(Reflect.apply(finish, iterator, []))) {
      throw new TypeError('Iterator return must produce an object')
    }
  }

  try {
    for (const [index, element] of pattern.elements.entries()) {
      if (element?.type === 'RestElement') {
        const rest: unknown[] = []
        while (!done) {
          const item = read()
          if (!done) rest.push(item)
        }
        bind(element, index, rest)
      } else {
        const item = read(element === null)
        if (element) bind(element, index, item)
      }
    }
  } catch (error) {
    if (!done) {
      try {
        close()
      } catch {
        // IteratorClose preserves the original binding or budget error.
      }
    }
    throw error
  }
  if (!done) close()
}

function getBindingKey(
  keyNode: ExpressionNode,
  computed: boolean,
  state: EvalState,
  evalNode: (node: ExpressionNode, state: EvalState) => unknown,
): string {
  if (!computed && keyNode.type === 'Identifier') return keyNode.name
  if (!computed && keyNode.type === 'Literal') return String(keyNode.value)
  return String(evalNode(keyNode, state))
}

function getRestIdentifier(binding: BindingPattern): Identifier {
  if (binding.type !== 'Identifier') {
    throw new JSEvalError('Object rest bindings require an identifier')
  }
  return binding
}

export function isArrowFunctionNode(node: ExpressionNode): node is ArrowFunctionExpression {
  return node.type === 'ArrowFunctionExpression'
}
