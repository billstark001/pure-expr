/** Limits on JSON data before validation. The root counts as one node at depth one. */
export interface InputLimits {
  maxInputDepth: number
  maxInputNodes: number
  /** Total UTF-16 length of string values and object keys, excluding array indices. */
  maxInputLength: number
}

export function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'prototype' || key === 'constructor'
}

type Visit = { value: object } | { leave: object }

export interface JSONSize {
  nodes: number
  length: number
}

interface InputIssue {
  message: string
  limit?: true
}

function exceeded(label: 'depth' | 'length' | 'node count', maximum: number): InputIssue {
  return { limit: true, message: `Input exceeds maximum ${label} (${maximum})` }
}

export function checkInput(input: unknown, limits: InputLimits): string | undefined {
  return inspectInput(input, limits)?.message
}

/** Inspect data descriptors only. Shared subtrees count once for each occurrence. */
export function inspectInput(
  input: unknown,
  limits: InputLimits,
  size?: JSONSize,
): InputIssue | undefined {
  const { maxInputDepth, maxInputNodes, maxInputLength } = limits
  if (maxInputNodes < 1) return exceeded('node count', maxInputNodes)
  if (maxInputDepth < 1) return exceeded('depth', maxInputDepth)
  let nodes = 1
  let length = 0

  // Charge scalars while reading their parent, before allocating any stack entry.
  function scalar(value: unknown) {
    if (value === null || typeof value === 'boolean' || Number.isFinite(value)) return
    if (typeof value !== 'string') return { message: 'Input must contain only JSON values' }
    length += value.length
    if (length > maxInputLength) return exceeded('length', maxInputLength)
  }

  if (input === null || typeof input !== 'object') {
    const error = scalar(input)
    if (size && !error) Object.assign(size, { nodes, length })
    return error
  }
  const pending: Visit[] = [{ value: input }]
  const ancestors = new Set<object>()
  try {
    while (pending.length) {
      const visit = pending.pop()!
      if ('leave' in visit) {
        ancestors.delete(visit.leave)
        continue
      }

      const { value } = visit
      if (ancestors.has(value)) return { message: 'Input must not contain circular references' }

      const array = Array.isArray(value)
      const proto = Object.getPrototypeOf(value)
      if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) {
        return { message: 'Input must contain only plain objects and arrays' }
      }
      // Reserve children before queuing them, including for very large sparse arrays.
      const fields = array ? value : Reflect.ownKeys(value)
      const count = fields.length
      nodes += count
      if (nodes > maxInputNodes) return exceeded('node count', maxInputNodes)
      if (count > 0 && ancestors.size + 1 >= maxInputDepth) {
        return exceeded('depth', maxInputDepth)
      }
      if (array && Reflect.ownKeys(value).length !== count + 1) {
        return { message: 'Expected dense arrays without extra properties' }
      }

      ancestors.add(value)
      pending.push({ leave: value })
      for (let i = 0; i < count; i++) {
        const key = array ? String(i) : fields[i]
        if (typeof key !== 'string') return { message: 'Input must not contain symbol keys' }
        if (!array) {
          if (isUnsafeKey(key)) return { message: `Unsafe input key '${key}'` }
          length += key.length
          if (length > maxInputLength) return exceeded('length', maxInputLength)
        }
        const descriptor = Object.getOwnPropertyDescriptor(value, key)
        if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) {
          return { message: 'Input must contain only enumerable data properties' }
        }
        const child: unknown = descriptor.value
        if (child !== null && typeof child === 'object') {
          pending.push({ value: child })
        } else {
          const error = scalar(child)
          if (error) return error
        }
      }
    }
  } catch {
    return { message: 'Input could not be inspected safely' }
  }
  if (size) Object.assign(size, { nodes, length })
}
