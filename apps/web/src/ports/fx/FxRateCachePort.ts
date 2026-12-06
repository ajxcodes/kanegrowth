import type { FxRateCacheEnvelope } from '@domain/fxCache'

export interface FxRateCachePort {
  read(): FxRateCacheEnvelope | null
  write(cache: FxRateCacheEnvelope): boolean
  clear(): void
}
