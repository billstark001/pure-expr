// Avoid requiring Node or DOM types in the expression engine.
interface WarningHost {
  process?: { emitWarning?: (message: string, type: string, code: string) => void }
  console?: { warn?: (message: string) => void }
}

export function warnDeprecatedImport(path: string, replacement: string): void {
  const message = `"${path}" is deprecated. Import from "${replacement}" instead.`
  const host = globalThis as WarningHost
  if (typeof host.process?.emitWarning === 'function') {
    host.process.emitWarning(message, 'DeprecationWarning', 'PURE_EXPR_DEPRECATED_IMPORT')
  } else {
    host.console?.warn?.(`DeprecationWarning: ${message}`)
  }
}
