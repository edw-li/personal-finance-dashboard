// Page-snapshot cache (2026-08-27 spec §1): in-memory, per-tab, token-scoped by the
// wipes below — a reload starts clean on purpose. Pages seed their useState
// initializers from here and revalidate on mount; api() drops the FAMILIES a non-GET can
// have moved (client.ts's MUTATION_FAMILIES — an unmapped path still wipes the whole map),
// and the 401 path + logout wipe it because a snapshot is session data.
//
// Values are stored by reference and treated as immutable: pages must never mutate a
// payload they read back (they don't — every load replaces whole objects).
const cache = new Map<string, unknown>()

// Keys whose snapshot another page SEEDED from the same request and that no visit to their own
// page has painted from yet (2026-12-15 design idea 5). A seeded first visit paints at once, with
// no skeleton, but it is still the reader's arrival on that page: it plays the entrance the way a
// fresh answer does. The mark is the one place that difference lives, so every consumer of a
// page's `fromCache` (the frame's data-arrival, the charts, the tiles' count-up, the meters) keeps
// reading one flag. The page's own write, a drop or a wipe ends the mark, and so does the page
// starting its revalidation (markSeen), so a revisit is a cached paint with no replay.
const seeded = new Set<string>()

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
  seeded.delete(key)
  notify(key, value)
}

/** Seed another page's snapshot from an answer this page already holds. Only for the very same
 *  request (endpoint and parameters), so the key is the destination's own. A key the destination
 *  has written itself is never replaced: that page has been seen, and its own answer stands until
 *  it revalidates. An earlier seed nobody has painted from yet gives way to the newer answer.
 *  Returns whether the seed was stored. */
export function seedSnapshot(key: string, value: unknown): boolean {
  if (cache.has(key) && !seeded.has(key)) return false
  cache.set(key, value)
  seeded.add(key)
  notify(key, value)
  return true
}

/** Whether the key holds a seed that no visit to its page has painted from yet. */
export function isSeeded(key: string): boolean {
  return seeded.has(key)
}

/** Whether a page mounting on this key paints a snapshot the reader has seen there before: a
 *  cached paint, which skips the entrance. False for a miss and for an unseen seed, which both
 *  arrive. Pure, so a page can read it in a useState initializer. */
export function paintedBefore(key: string): boolean {
  return cache.has(key) && !seeded.has(key)
}

/** The page has painted from this key: a later mount is a revisit. Called as the page starts its
 *  revalidation, so a revalidation that fails cannot leave the seed to replay the arrival. */
export function markSeen(key: string): void {
  seeded.delete(key)
}

export function clearSnapshots(): void {
  const keys = [...cache.keys()]
  cache.clear()
  seeded.clear()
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
      seeded.delete(key)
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
