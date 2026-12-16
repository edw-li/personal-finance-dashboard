import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearSnapshots,
  clearSnapshotsWhere,
  getSnapshot,
  isSeeded,
  markSeen,
  onSnapshotChange,
  paintedBefore,
  seedSnapshot,
  setSnapshot,
} from './snapshotCache'

beforeEach(() => clearSnapshots())

describe('snapshotCache', () => {
  it('stores and returns a value by key', () => {
    setSnapshot('overview', { a: 1 })
    expect(getSnapshot<{ a: number }>('overview')).toEqual({ a: 1 })
  })

  it('returns undefined for a missing key', () => {
    expect(getSnapshot('nope')).toBeUndefined()
  })

  it('overwrites on repeat set', () => {
    setSnapshot('k', 1)
    setSnapshot('k', 2)
    expect(getSnapshot('k')).toBe(2)
  })

  it('clears everything at once', () => {
    setSnapshot('a', 1)
    setSnapshot('b', 2)
    clearSnapshots()
    expect(getSnapshot('a')).toBeUndefined()
    expect(getSnapshot('b')).toBeUndefined()
  })

  // Family invalidation (2026-09-03 shell spec §13): a spending edit has no business
  // costing the portfolio page its instant paint.
  it('drops only the keys the predicate accepts', () => {
    setSnapshot('spending', 1)
    setSnapshot('spending:2026-09', 2)
    setSnapshot('portfolio:all', 3)
    clearSnapshotsWhere((key) => key === 'spending' || key.startsWith('spending:'))
    expect(getSnapshot('spending')).toBeUndefined()
    expect(getSnapshot('spending:2026-09')).toBeUndefined()
    expect(getSnapshot('portfolio:all')).toBe(3)
  })

  // Deleting while iterating the live map is how a half-cleared cache happens; the
  // snapshot of the keys is the point of the test, not an implementation detail.
  it('survives a predicate that accepts every key', () => {
    setSnapshot('a', 1)
    setSnapshot('b', 2)
    setSnapshot('c', 3)
    clearSnapshotsWhere(() => true)
    expect(getSnapshot('a')).toBeUndefined()
    expect(getSnapshot('b')).toBeUndefined()
    expect(getSnapshot('c')).toBeUndefined()
  })

  // The sidebar's task marks outlive every page, so they listen for the writes and drops a page
  // would only notice on its next mount (2026-12-15 design idea 7).
  describe('change listeners', () => {
    it('hears every write with its value, and every drop as undefined, after the wipe', () => {
      const heard: [string, unknown][] = []
      const stop = onSnapshotChange((key, value) => heard.push([key, value]))
      setSnapshot('shell:coverage', 1)
      setSnapshot('taxes:x', 2)
      setSnapshot('portfolio', 3)
      clearSnapshotsWhere((key) => key.startsWith('shell'))
      expect(heard).toEqual([['shell:coverage', 1], ['taxes:x', 2], ['portfolio', 3], ['shell:coverage', undefined]])
      heard.length = 0
      clearSnapshots()
      expect(heard).toEqual([['taxes:x', undefined], ['portfolio', undefined]])
      stop()
      setSnapshot('a', 1)
      expect(heard).toHaveLength(2)
    })

    it('says nothing about a key that was not there', () => {
      const listener = vi.fn()
      const stop = onSnapshotChange(listener)
      clearSnapshotsWhere(() => true)
      clearSnapshots()
      expect(listener).not.toHaveBeenCalled()
      stop()
    })

    it('lets a drop listener read the finished wipe', () => {
      setSnapshot('spending', 1)
      setSnapshot('spending:2026-09', 2)
      const left: unknown[] = []
      const stop = onSnapshotChange(() => left.push(getSnapshot('spending:2026-09')))
      clearSnapshotsWhere((key) => key.startsWith('spending'))
      expect(left).toEqual([undefined, undefined])
      stop()
    })
  })

  // Seeds (2026-12-15 design idea 5): another page's answer to the very same request, painted at
  // once on the destination's first visit, which still counts as an arrival there.
  describe('seeds', () => {
    it('stores a seed under the key and marks it unseen', () => {
      expect(seedSnapshot('net-worth:monthly:all:latest', { n: 1 })).toBe(true)
      expect(getSnapshot('net-worth:monthly:all:latest')).toEqual({ n: 1 })
      expect(isSeeded('net-worth:monthly:all:latest')).toBe(true)
      // A first visit on a seed is an arrival, not a cached paint.
      expect(paintedBefore('net-worth:monthly:all:latest')).toBe(false)
    })

    it("never replaces the destination page's own answer", () => {
      setSnapshot('spending', 'own')
      expect(seedSnapshot('spending', 'seed')).toBe(false)
      expect(getSnapshot('spending')).toBe('own')
      expect(isSeeded('spending')).toBe(false)
      expect(paintedBefore('spending')).toBe(true)
    })

    it('lets a newer seed replace an unseen one', () => {
      seedSnapshot('spending', 'older')
      expect(seedSnapshot('spending', 'newer')).toBe(true)
      expect(getSnapshot('spending')).toBe('newer')
      expect(isSeeded('spending')).toBe(true)
    })

    it("ends the mark with the page's own write, with markSeen, and with a drop or a wipe", () => {
      seedSnapshot('a', 1)
      setSnapshot('a', 2)
      expect(isSeeded('a')).toBe(false)
      expect(paintedBefore('a')).toBe(true)

      seedSnapshot('b', 1)
      markSeen('b')
      expect(isSeeded('b')).toBe(false)
      expect(getSnapshot('b')).toBe(1)
      expect(paintedBefore('b')).toBe(true)

      seedSnapshot('c', 1)
      clearSnapshotsWhere((key) => key === 'c')
      expect(isSeeded('c')).toBe(false)
      // A key that comes back after the drop is the page's own, never a stale mark's.
      setSnapshot('c', 2)
      expect(paintedBefore('c')).toBe(true)

      seedSnapshot('d', 1)
      clearSnapshots()
      expect(isSeeded('d')).toBe(false)
      expect(paintedBefore('d')).toBe(false)
    })

    it('tells the listeners about a seed like any other write', () => {
      const listener = vi.fn()
      const stop = onSnapshotChange(listener)
      seedSnapshot('spending', 1)
      expect(listener).toHaveBeenCalledWith('spending', 1)
      stop()
    })
  })
})
