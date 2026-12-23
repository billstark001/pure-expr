import type { CollectedScanTokens, JSScanProfile } from './scanner.js'

// A single entry bounds retention even when many different documents are
// scanned. Keep caller-owned options, location origins and ASTs out of it.
interface ScanDocument {
  readonly source: string
  lineStarts?: number[]
  window?: {
    profile: JSScanProfile
    collected: CollectedScanTokens
    restarts: Map<number, number>
  }
}

let lastDocument: ScanDocument | undefined

export function canIndexSource(source: string): boolean {
  return source.length >= 256 && source.length <= 64 * 1024
}

export function scanDocument(source: string): ScanDocument {
  if (lastDocument?.source !== source) {
    // The document itself may be a substring of a much larger host buffer.
    lastDocument = { source: [source[0], source.slice(1)].join('') }
  }
  return lastDocument
}
