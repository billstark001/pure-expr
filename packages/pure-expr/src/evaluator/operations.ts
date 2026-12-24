import type {
  AstNode,
  BinaryExpression,
  Identifier,
  LogicalExpression,
  MemberExpression,
  UnaryExpression,
  UpdateExpression,
} from '../node-types.js'
import {
  isLogicalAssignmentOperator,
  type SupportedAssignmentOperator,
  type SupportedUpdateOperator,
} from '../operators.js'
import {
  assignScopeBinding,
  getObjectLiteralMode,
  isObjectLike,
  isPlainObjectRecord,
  resolveScopeBinding,
} from './context.js'
import { BLOCKED_GLOBALS, BLOCKED_PROPS } from './security.js'
import { consumeStep, ensureEvalScope } from './state.js'
import {
  type DirectEvalState,
  type DirectLocalEvalState,
  type EvalState,
  JSEvalError,
  type PropertyAccessPolicy,
  UNINITIALIZED_ARROW_PARAM,
  UnresolvedIdentifierError,
} from './types.js'

export function resolveIdentifier(node: Identifier, state: EvalState): unknown {
  if (state.kind === 'direct') return resolveDirectIdentifier(node, state)
  if (node.name === 'undefined') return undefined
  if (BLOCKED_GLOBALS.has(node.name)) {
    throw new JSEvalError(`Access to '${node.name}' is not permitted`, node)
  }
  let value: unknown
  if (state.kind === 'direct-local') {
    if (Object.prototype.hasOwnProperty.call(state.locals, node.name)) {
      value = state.locals[node.name]
    } else {
      const context = state.rootContext
      if (!Object.prototype.hasOwnProperty.call(context, node.name)) {
        throw new UnresolvedIdentifierError(node)
      }
      value = context[node.name]
    }
  } else {
    const scope = state.scope
    if (Object.prototype.hasOwnProperty.call(scope.locals, node.name)) {
      value = scope.locals[node.name]
    } else if (!scope.parent && scope.environment.directContext) {
      const context = scope.environment.directContext
      if (!Object.prototype.hasOwnProperty.call(context, node.name)) {
        throw new UnresolvedIdentifierError(node)
      }
      value = context[node.name]
    } else {
      value = resolveScopeBinding(scope, node)
    }
  }
  if (value === UNINITIALIZED_ARROW_PARAM) {
    throw new JSEvalError(`Cannot access '${node.name}' before initialization`, node)
  }
  return value
}

export function resolveDirectIdentifier(node: Identifier, state: EvalState): unknown {
  if (node.name === 'undefined') return undefined
  if (BLOCKED_GLOBALS.has(node.name)) {
    throw new JSEvalError(`Access to '${node.name}' is not permitted`, node)
  }
  const context = (state as DirectEvalState).context
  if (!Object.prototype.hasOwnProperty.call(context, node.name)) {
    throw new UnresolvedIdentifierError(node)
  }
  const value = context[node.name]
  if (value === UNINITIALIZED_ARROW_PARAM) {
    throw new JSEvalError(`Cannot access '${node.name}' before initialization`, node)
  }
  return value
}

export function resolveDirectLocalIdentifier(node: Identifier, state: EvalState): unknown {
  if (node.name === 'undefined') return undefined
  if (BLOCKED_GLOBALS.has(node.name)) {
    throw new JSEvalError(`Access to '${node.name}' is not permitted`, node)
  }
  const directState = state as DirectLocalEvalState
  let value: unknown
  if (Object.prototype.hasOwnProperty.call(directState.locals, node.name)) {
    value = directState.locals[node.name]
  } else {
    const context = directState.rootContext
    if (!Object.prototype.hasOwnProperty.call(context, node.name)) {
      throw new UnresolvedIdentifierError(node)
    }
    value = context[node.name]
  }
  if (value === UNINITIALIZED_ARROW_PARAM) {
    throw new JSEvalError(`Cannot access '${node.name}' before initialization`, node)
  }
  return value
}

export function compileDirectLocalIdentifier(
  node: Identifier,
  boundNames: ReadonlySet<string>,
): (state: EvalState) => unknown {
  const { name } = node
  if (name === 'undefined') return () => undefined
  if (BLOCKED_GLOBALS.has(name)) {
    return () => {
      throw new JSEvalError(`Access to '${name}' is not permitted`, node)
    }
  }
  if (boundNames.has(name)) {
    return (state) => {
      const value = (state as DirectLocalEvalState).locals[name]
      if (value === UNINITIALIZED_ARROW_PARAM) {
        throw new JSEvalError(`Cannot access '${name}' before initialization`, node)
      }
      return value
    }
  }
  return (state) => {
    const context = (state as DirectLocalEvalState).rootContext
    if (!Object.prototype.hasOwnProperty.call(context, name)) {
      throw new UnresolvedIdentifierError(node)
    }
    return context[name]
  }
}

export function assignIdentifier(node: Identifier, value: unknown, state: EvalState): unknown {
  if (node.name === 'undefined' || BLOCKED_GLOBALS.has(node.name)) {
    throw new JSEvalError(`Access to '${node.name}' is not permitted`, node)
  }
  return assignScopeBinding(ensureEvalScope(state), node.name, value, node)
}

export function isAssignmentShortCircuited(
  operator: SupportedAssignmentOperator,
  current: unknown,
): boolean {
  if (!isLogicalAssignmentOperator(operator)) return false
  switch (operator) {
    case '&&=':
      return !current
    case '||=':
      return !!current
    case '??=':
      return current !== null && current !== undefined
    default:
      return assertUnknownOperator('assignment', operator)
  }
}

export function applyAssignmentOperator(
  operator: SupportedAssignmentOperator,
  left: unknown,
  right: unknown,
): unknown {
  switch (operator) {
    case '=':
      return right
    case '+=':
      return (left as any) + (right as any)
    case '-=':
      return (left as any) - (right as any)
    case '*=':
      return (left as any) * (right as any)
    case '/=':
      return (left as any) / (right as any)
    case '%=':
      return (left as any) % (right as any)
    case '**=':
      return (left as any) ** (right as any)
    case '&=':
      return (left as any) & (right as any)
    case '|=':
      return (left as any) | (right as any)
    case '^=':
      return (left as any) ^ (right as any)
    case '<<=':
      return (left as any) << (right as any)
    case '>>=':
      return (left as any) >> (right as any)
    case '>>>=':
      return (left as any) >>> (right as any)
    case '&&=':
    case '||=':
    case '??=':
      return right
    default:
      return assertUnknownOperator('assignment', operator)
  }
}

export interface UpdateOperatorResult {
  readonly result: number | bigint
  readonly updated: number | bigint
}

export function applyUpdateOperator(node: UpdateExpression, value: unknown): UpdateOperatorResult {
  // ECMAScript update expressions use ToNumeric, which preserves BigInt while
  // correctly handling objects whose primitive conversion produces a BigInt.
  let updated = value as any
  const result = node.prefix
    ? node.operator === '++'
      ? ++updated
      : --updated
    : node.operator === '++'
      ? updated++
      : updated--
  return { result, updated }
}

export function toPropertyKey(value: unknown): string | symbol {
  if (typeof value === 'symbol' || typeof value === 'string') return value
  if (!isObjectLike(value)) return String(value)
  // Let the engine perform ToPropertyKey once, including boxed symbols and
  // objects whose Symbol.toPrimitive returns a symbol for the string hint.
  return Reflect.ownKeys({ [value as unknown as PropertyKey]: true })[0]
}

function assertPropertyAllowed(
  key: string | symbol,
  node: AstNode,
  kind: 'property' | 'method' = 'property',
): void {
  if (typeof key === 'string' && BLOCKED_PROPS.has(key)) {
    throw new JSEvalError(`Access to ${kind} '${String(key)}' is not permitted`, node)
  }
}

/** JavaScript-compatible property access, including inherited properties. */
export const inheritedPropertyAccess: PropertyAccessPolicy = ({ target, key }) =>
  (Object(target) as Record<string | symbol, unknown>)[key]

/** Property access policy that rejects inherited properties. */
export const ownPropertyAccess: PropertyAccessPolicy = ({ target, key, kind, node }) => {
  const boxed = Object(target)
  if (!Object.prototype.hasOwnProperty.call(boxed, key)) {
    throw new JSEvalError(
      `${kind === 'method' ? 'Method' : 'Property'} '${String(key)}' is not an own property`,
      node,
    )
  }
  return (boxed as Record<string | symbol, unknown>)[key]
}

/** Read own data properties and treat absent or inherited keys as undefined. */
export const ownDataPropertyAccess: PropertyAccessPolicy = ({ target, key, kind, node }) => {
  assertPropertyAllowed(key, node, kind)
  return readOwnDataProperty(target, key, node)
}

function readOwnDataProperty(target: unknown, key: string | symbol, node: AstNode): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(Object(target), key)
  if (!descriptor) return undefined
  if (!Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
    throw new JSEvalError(`Access to accessor property '${String(key)}' is not permitted`, node)
  }
  return descriptor.value
}

export function readProperty(
  target: unknown,
  key: string | symbol,
  node: AstNode,
  state: EvalState,
  kind: 'property' | 'method' = 'property',
): unknown {
  assertPropertyAllowed(key, node, kind)
  return accessProperty(target, key, node, state, kind)
}

function accessProperty(
  target: unknown,
  key: string | symbol,
  node: AstNode,
  state: EvalState,
  kind: 'property' | 'method',
  legacySpread = false,
): unknown {
  const policy = state.opts.propertyAccess
  if (!policy) return (Object(target) as Record<string | symbol, unknown>)[key]
  // Only legacy spread reaches this point without a blocked-key check.
  if (policy === ownDataPropertyAccess && !legacySpread)
    return readOwnDataProperty(target, key, node)
  return policy({ target, key, kind, node })
}

// Object rest supplies its excluded keys. Only literal spread supports the
// legacy Object.assign semantics and the plain-object input restriction.
export function copyDataProperties(
  target: Record<string | symbol, unknown>,
  source: unknown,
  node: AstNode,
  state: EvalState,
  excluded?: ReadonlySet<string | symbol>,
): void {
  if (source == null) return
  const mode = getObjectLiteralMode(state.opts)
  const legacy = !excluded && mode === 'none'
  if (
    !excluded &&
    (mode === 'plain-object-only' || mode === 'safe') &&
    !isPlainObjectRecord(source)
  ) {
    throw new JSEvalError(
      'Object spread source must be a plain object or null-prototype object',
      node,
    )
  }

  const boxed = Object(source)
  for (const key of Reflect.ownKeys(boxed)) {
    if (!Object.prototype.propertyIsEnumerable.call(boxed, key)) continue
    consumeStep(state, node)
    if (excluded?.has(key)) continue
    if (!legacy && typeof key === 'string' && BLOCKED_PROPS.has(key)) continue
    const value = accessProperty(boxed, key, node, state, 'property', legacy)
    if (legacy) target[key] = value
    else
      Object.defineProperty(target, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      })
  }
}

// Validate before evaluating the right operand, even for a plain assignment
// that never reads the previous value or invokes the property access policy.
export function readMemberForWrite(
  node: MemberExpression,
  target: unknown,
  key: string | symbol,
  operator: SupportedAssignmentOperator | SupportedUpdateOperator,
  state: EvalState,
): unknown {
  if (node.optional) throw new JSEvalError('Optional chains are not valid write targets', node)
  if (target == null) {
    throw new JSEvalError(
      `Cannot set properties of ${target === null ? 'null' : 'undefined'}`,
      node,
    )
  }
  assertPropertyAllowed(key, node)
  return operator === '=' ? undefined : accessProperty(target, key, node, state, 'property')
}

export function assertMemberWriteAllowed(node: MemberExpression, state: EvalState): void {
  if (!state.opts.allowMemberWrites) {
    throw new JSEvalError('Member writes are not enabled', node)
  }
  if (state.opts.writes !== 'commit') {
    throw new JSEvalError("Member writes require writes: 'commit'", node)
  }
}

export function writeProperty(
  target: unknown,
  key: string | symbol,
  value: unknown,
  node: MemberExpression,
): unknown {
  if ((typeof target !== 'object' || target === null) && typeof target !== 'function') {
    throw new JSEvalError(`Cannot assign to property '${String(key)}' on a primitive value`, node)
  }
  if (!Reflect.set(target, key, value)) {
    throw new JSEvalError(`Cannot assign to property '${String(key)}'`, node)
  }
  return value
}

export function applyUnaryOperator(node: UnaryExpression, value: unknown): unknown {
  switch (node.operator) {
    case '!':
      return !value
    case '~':
      return ~(value as any)
    case '+':
      return +(value as any)
    case '-':
      return -(value as any)
    case 'typeof':
      return typeof value
    case 'void':
      return undefined
    default:
      return assertUnknownOperator('unary', node.operator, node)
  }
}

export function applyBinaryOperator(
  node: BinaryExpression,
  left: unknown,
  right: unknown,
): unknown {
  switch (node.operator) {
    case '+':
      return (left as any) + (right as any)
    case '-':
      return (left as any) - (right as any)
    case '*':
      return (left as any) * (right as any)
    case '/':
      return (left as any) / (right as any)
    case '%':
      return (left as any) % (right as any)
    case '**':
      return (left as any) ** (right as any)
    case '&':
      return (left as any) & (right as any)
    case '|':
      return (left as any) | (right as any)
    case '^':
      return (left as any) ^ (right as any)
    case '<<':
      return (left as any) << (right as any)
    case '>>':
      return (left as any) >> (right as any)
    case '>>>':
      return (left as any) >>> (right as any)
    case '==':
      // oxlint-disable-next-line eqeqeq -- Evaluate JavaScript's loose equality operator.
      return left == right
    case '!=':
      // oxlint-disable-next-line eqeqeq -- Evaluate JavaScript's loose inequality operator.
      return left != right
    case '===':
      return left === right
    case '!==':
      return left !== right
    case '<':
      return (left as any) < (right as any)
    case '>':
      return (left as any) > (right as any)
    case '<=':
      return (left as any) <= (right as any)
    case '>=':
      return (left as any) >= (right as any)
    case 'instanceof':
      return (left as any) instanceof (right as any)
    case 'in':
      return (left as any) in (right as any)
    default:
      return assertUnknownOperator('binary', node.operator, node)
  }
}

export function evaluateLogicalOperator(
  node: LogicalExpression,
  left: unknown,
  evaluateRight: () => unknown,
): unknown {
  switch (node.operator) {
    case '&&':
      return left ? evaluateRight() : left
    case '||':
      return left ? left : evaluateRight()
    case '??':
      return left != null ? left : evaluateRight()
    default:
      return assertUnknownOperator('logical', node.operator, node)
  }
}

function assertUnknownOperator(kind: string, operator: never, node?: AstNode): never {
  throw new JSEvalError(`Unknown ${kind} operator '${String(operator)}'`, node)
}
