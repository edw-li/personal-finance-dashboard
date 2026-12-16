// Page-snapshot cache (2026-08-27 spec §1): in-memory, per-tab, token-scoped by the
// wipes below — a reload starts clean on purpose. Pages seed their useState
// initializers from here and revalidate on mount; api() drops the FAMILIES a non-GET can
// have moved (client.ts's MUTATION_FAMILIES — an unmapped path still wipes the whole map),
// and the 401 path + logout wipe it because a snapshot is session data.
//
// Values are stored by reference and treated as immutable: pages must never mutate a
// payload they read back (they don't — every load replaces whole objects).
const cache = new Map<string, unknown>()

/** Told about every write (`value` is what was stored) and every drop (`value` undefined).
 *  The shell's sidebar marks outlive every page, so they cannot re-read on mount the way a
 *  page does: they listen here instead, and the family a mutation drops is the same signal
 *  that refreshes the page it moved. */
export type SnapshotListener = (key: string, value: unknown) => void
const listeners = new Set<SnapshotListener>()

function notify(key: string, value: unknown): void {
  // A copy, so a listener that unsubscribes (or subscribes) mid-notification cannot skip or
  // double-call another.
  for (const listener of [...listeners]) listener(key, value)
}

export function getSnapshot<T>(key: string): T | undefined {
  return cache.get(key) as T | undefined
}

export function setSnapshot(key: string, value: unknown): void {
  cache.set(key, value)
  notify(key, value)
}

export function clearSnapshots(): void {
  const keys = [...cache.keys()]
  cache.clear()
  for (const key of keys) notify(key, undefined)
}

/** Drop every key the predicate accepts (family invalidation, 2026-09-03 shell spec §13):
 *  api() uses it to spare the pages a mutation cannot have moved. The keys are copied out
 *  first so the predicate runs against a stable list while entries are being deleted. */
export function clearSnapshotsWhere(predicate: (key: string) => boolean): void {
  const dropped: string[] = []
  for (const key of [...cache.keys()]) {
    if (predicate(key)) {
      cache.delete(key)
      dropped.push(key)
    }
  }
  // After the whole wipe, so a listener that reads the cache back sees it finished.
  for (const key of dropped) notify(key, undefined)
}

/** Subscribe to writes and drops; returns the unsubscribe. */
export function onSnapshotChange(listener: SnapshotListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
