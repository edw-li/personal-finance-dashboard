import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EASE_OUT, MOTION_MS } from '../../theme/motion'
import {
  ROW_MOTION_ID,
  armGrowIn,
  cancelRowMotion,
  collapseOut,
  growIn,
  wipeFrames,
} from './rowMotion'

// 2026-12-09 dialog polish spec §9.1 (D46). jsdom has no layout and no element.animate: each row's box is
// stubbed, and animate() records what it was asked and hands back a fake Animation the test can finish.

interface FakeAnimation {
  target: HTMLElement
  frames: Keyframe[]
  options: KeyframeAnimationOptions
  id: string
  playState: AnimationPlayState
  /** 0 as made, as a real animation's is before its first frame; a test sets it to stand mid-glide. */
  currentTime: number | null
  playbackRate: number
  /** Set by a reverse() from time 0 (or none): the spec's auto-rewind seeks such an animation to its END
   *  first, so a roll-up reversed there shows its row rolled up before it unrolls (measured in Edge 158). */
  rewoundToEnd: boolean
  cancel: ReturnType<typeof vi.fn>
  reverse: ReturnType<typeof vi.fn>
  pause: ReturnType<typeof vi.fn>
  finished: Promise<FakeAnimation>
  /** Ends the animation where it is going (a reverse included). */
  end: () => void
}

let made: FakeAnimation[] = []
const boxes = new WeakMap<Element, { top: number; left: number; height: number }>()

function fakeAnimate(this: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions): FakeAnimation {
  let end!: () => void
  const animation = {
    target: this,
    frames,
    options,
    id: options.id ?? '',
    playState: 'running',
    currentTime: 0,
    playbackRate: 1,
    rewoundToEnd: false,
  } as FakeAnimation
  animation.finished = new Promise<FakeAnimation>((resolve, reject) => {
    end = () => {
      animation.playState = 'finished'
      resolve(animation)
    }
    animation.cancel = vi.fn(() => {
      if (animation.playState === 'running') reject(new DOMException('cancelled', 'AbortError'))
      animation.playState = 'idle'
    })
  })
  animation.finished.catch(() => {})
  animation.end = end
  animation.reverse = vi.fn(() => {
    if (animation.currentTime === null || animation.currentTime <= 0) {
      animation.rewoundToEnd = true
      animation.currentTime = Number(options.duration ?? 0)
    }
    animation.playbackRate *= -1
  })
  animation.pause = vi.fn(() => {
    animation.playState = 'paused'
  })
  made.push(animation)
  return animation
}

const on = (element: Element) => made.filter((animation) => animation.target === element)
const live = (element: Element) => on(element).filter((animation) => animation.playState !== 'idle')
/** MutationObserver callbacks are microtasks; a macrotask turn runs them all. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
/** Every animation made so far, `ms` into its glide. */
const advance = (ms: number) => {
  for (const animation of made) animation.currentTime = ms
}

/** `count` rows of `height`px stacked from `top` in one tbody, each in the same column. */
function table(count: number, { top = 100, height = 40 } = {}) {
  const element = document.createElement('table')
  const body = element.createTBody()
  const rows = Array.from({ length: count }, (_, index) => {
    const row = body.insertRow()
    row.dataset.row = String(index)
    boxes.set(row, { top: top + index * height, left: 20, height })
    return row
  })
  document.body.append(element)
  return { element, body, rows }
}

beforeEach(() => {
  made = []
  Object.defineProperty(HTMLElement.prototype, 'animate', { value: vi.fn(fakeAnimate), configurable: true, writable: true })
  Object.defineProperty(HTMLElement.prototype, 'getAnimations', {
    value(this: HTMLElement) {
      return live(this)
    },
    configurable: true,
    writable: true,
  })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const box = boxes.get(this) ?? { top: 0, left: 0, height: 0 }
    return { top: box.top, left: box.left, height: box.height, bottom: box.top + box.height, right: box.left + 400, width: 400, x: box.left, y: box.top, toJSON: () => ({}) } as DOMRect
  })
})

afterEach(() => {
  document.body.replaceChildren()
  document.documentElement.classList.remove('reorder-active')
  Reflect.deleteProperty(HTMLElement.prototype, 'animate')
  Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const SHOWN = 'inset(0 0 0 0)'
const HIDDEN = 'inset(0 0 100% 0)'
const GLIDE = { id: ROW_MOTION_ID, duration: MOTION_MS.glide, easing: EASE_OUT }

describe('wipeFrames — one edge across the unit', () => {
  it('rolls a single row up from its foot, or unrolls it from its top', () => {
    expect(wipeFrames([40], 0, 'out')).toEqual([{ clipPath: SHOWN, offset: 0 }, { clipPath: HIDDEN, offset: 1 }])
    expect(wipeFrames([40], 0, 'in')).toEqual([{ clipPath: HIDDEN, offset: 0 }, { clipPath: SHOWN, offset: 1 }])
  })

  it('clips each part of a pair only while the edge crosses it', () => {
    // A 30px review over its 60px detail: rolling up, the detail goes in the first two thirds, the review
    // in the last third; unrolling, the review shows in the first third.
    expect(wipeFrames([30, 60], 0, 'out')).toEqual([
      { clipPath: SHOWN, offset: 0 },
      { clipPath: SHOWN, offset: 0.6667 },
      { clipPath: HIDDEN, offset: 1 },
    ])
    expect(wipeFrames([30, 60], 1, 'out')).toEqual([
      { clipPath: SHOWN, offset: 0 },
      { clipPath: HIDDEN, offset: 0.6667 },
      { clipPath: HIDDEN, offset: 1 },
    ])
    expect(wipeFrames([30, 60], 0, 'in')).toEqual([
      { clipPath: HIDDEN, offset: 0 },
      { clipPath: SHOWN, offset: 0.3333 },
      { clipPath: SHOWN, offset: 1 },
    ])
  })
})

describe('collapseOut', () => {
  it('rolls the row up while the rows below move up by its height, held until it leaves', () => {
    const { rows } = table(4)
    collapseOut(rows[1])
    expect(on(rows[0])).toEqual([])
    const [wipe] = on(rows[1])
    expect(wipe.frames).toEqual([{ clipPath: SHOWN, offset: 0 }, { clipPath: HIDDEN, offset: 1 }])
    expect(wipe.options).toEqual({ ...GLIDE, fill: 'forwards' })
    for (const below of [rows[2], rows[3]]) {
      const [move] = on(below)
      expect(move.frames).toEqual([{ translate: '0px 0px' }, { translate: '0px -40px' }])
      expect(move.options).toEqual({ ...GLIDE, fill: 'forwards', composite: 'add' })
    }
  })

  it('lets the rows below go in the microtask after the row leaves, and says so', async () => {
    const { rows } = table(3)
    const collapse = collapseOut(rows[0])
    await flush()
    expect(live(rows[1])).toHaveLength(1) // held while the request runs
    rows[0].remove()
    await flush()
    expect(live(rows[1])).toEqual([])
    expect(live(rows[2])).toEqual([])
    expect(live(rows[0])).toEqual([])
    await expect(collapse.done).resolves.toBe('left')
  })

  it('sees a row group that empties and goes whole', async () => {
    const { element, body, rows } = table(1)
    const later = element.createTBody()
    const heading = later.insertRow()
    boxes.set(heading, { top: 140, left: 20, height: 30 })
    const collapse = collapseOut(rows[0])
    expect(on(heading)[0].frames).toEqual([{ translate: '0px 0px' }, { translate: '0px -40px' }])
    body.remove()
    await flush()
    expect(live(heading)).toEqual([])
    await expect(collapse.done).resolves.toBe('left')
  })

  it('restore() unrolls a refused row back and glides the rows below back down', async () => {
    const { rows } = table(3)
    const collapse = collapseOut(rows[0])
    advance(90) // the refusal lands mid-glide
    collapse.restore()
    for (const animation of [...on(rows[0]), ...on(rows[1]), ...on(rows[2])]) {
      expect(animation.reverse).toHaveBeenCalledTimes(1)
      expect(animation.rewoundToEnd).toBe(false) // back from where it got to
      expect(animation.cancel).not.toHaveBeenCalled()
    }
    for (const animation of made) animation.end()
    await expect(collapse.done).resolves.toBe('restored')
    for (const animation of made) expect(animation.cancel).toHaveBeenCalled()
    // Restored, the row no longer waits to leave: its removal later moves nothing.
    collapse.restore()
    expect(on(rows[0])[0].reverse).toHaveBeenCalledTimes(1)
  })

  it('restore() in the frame the roll-up began puts the row straight back, never snapping it shut first', async () => {
    const { rows } = table(3)
    const collapse = collapseOut(rows[0])
    collapse.restore() // a refusal before the first frame: every animation still at 0
    expect(made).toHaveLength(3)
    for (const animation of made) {
      expect(animation.reverse).not.toHaveBeenCalled()
      expect(animation.rewoundToEnd).toBe(false)
      expect(animation.cancel).toHaveBeenCalled()
    }
    await expect(collapse.done).resolves.toBe('restored')
  })

  it('restore() puts the row straight back once motion is reduced, even mid-glide', async () => {
    const { rows } = table(3)
    const collapse = collapseOut(rows[0])
    advance(90)
    vi.stubGlobal('matchMedia', () => ({ matches: true })) // switched on while the request ran
    collapse.restore()
    for (const animation of made) {
      expect(animation.reverse).not.toHaveBeenCalled()
      expect(animation.cancel).toHaveBeenCalled()
    }
    await expect(collapse.done).resolves.toBe('restored')
  })

  it('restore() on a row that left with its whole list lets go without a move', async () => {
    const { element, rows } = table(2)
    const collapse = collapseOut(rows[0])
    element.remove() // the observer's own scope went: no record ever comes
    collapse.restore()
    for (const animation of made) {
      expect(animation.reverse).not.toHaveBeenCalled()
      expect(animation.playState).toBe('idle')
    }
    await expect(collapse.done).resolves.toBe('left')
  })

  it("takes a review's open detail row with it: both roll up as one, and the rows below move by both heights", () => {
    const { body, rows } = table(1)
    const detail = body.insertRow()
    detail.className = 'comp-review-detail'
    boxes.set(detail, { top: 140, left: 20, height: 80 })
    const next = body.insertRow()
    boxes.set(next, { top: 220, left: 20, height: 40 })
    collapseOut(rows[0])
    expect(on(rows[0])[0].frames).toEqual(wipeFrames([40, 80], 0, 'out'))
    expect(on(detail)[0].frames).toEqual(wipeFrames([40, 80], 1, 'out'))
    expect(on(next)[0].frames).toEqual([{ translate: '0px 0px' }, { translate: '0px -120px' }])
  })

  it("moves the table's foot with the rows above it: ESPP's Held and Sold totals", () => {
    const { element, rows } = table(3)
    const foot = element.createTFoot()
    const held = foot.insertRow()
    boxes.set(held, { top: 220, left: 20, height: 34 })
    const sold = foot.insertRow()
    boxes.set(sold, { top: 254, left: 20, height: 34 })
    collapseOut(rows[1])
    for (const below of [rows[2], held, sold]) {
      expect(on(below)[0].frames).toEqual([{ translate: '0px 0px' }, { translate: '0px -40px' }])
    }
  })

  it('leaves any other row to its fold in feedback.css: nothing clipped, held or marked', async () => {
    // A calendar chip, a card credit, a budget history line: the fold carries what follows the row,
    // past its list too, where a clip would hold the row's box open until the reload.
    const list = document.createElement('ul')
    const items = ['li', 'div'].map((tag, index) => {
      const item = document.createElement(tag)
      boxes.set(item, { top: 100 + index * 30, left: 20, height: 30 })
      list.append(item)
      return item
    })
    document.body.append(list)
    for (const item of items) {
      const collapse = collapseOut(item)
      expect(made).toEqual([])
      expect(item.getAttributeNames()).toEqual([])
      await expect(collapse.done).resolves.toBe('none')
    }
  })

  it('moves only the rows that can reach the window during the glide', () => {
    vi.stubGlobal('innerHeight', 200)
    // Tops 140 … 300 below the leaving row: moved up 40px, a row reaches a 200px window only while its
    // top is under 240, so the rows at 260 and 300 stay put.
    const { rows } = table(6)
    collapseOut(rows[0])
    expect(rows.slice(1).map((row) => on(row).length)).toEqual([1, 1, 1, 0, 0])
  })

  it('glides nothing in a list that does not stack (a wrap of chips)', () => {
    const { rows } = table(2)
    boxes.set(rows[1], { top: 100, left: 300, height: 40 })
    collapseOut(rows[0])
    expect(on(rows[0])).toHaveLength(1)
    expect(on(rows[1])).toEqual([])
  })

  it('does nothing under reduced motion, without animate, with no height, or while a drag holds the list', async () => {
    const quiet = async (row: HTMLElement) => {
      const collapse = collapseOut(row)
      expect(made).toEqual([])
      await expect(collapse.done).resolves.toBe('none')
      collapse.restore() // a no-op, never a throw
    }
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    await quiet(table(2).rows[0])
    vi.unstubAllGlobals()

    const unlaid = table(2).rows[0]
    boxes.delete(unlaid)
    await quiet(unlaid)

    const dragged = table(3).rows
    dragged[2].setAttribute('data-reorder', 'shifting')
    await quiet(dragged[0])
    document.documentElement.classList.add('reorder-active')
    await quiet(table(2).rows[0])
    document.documentElement.classList.remove('reorder-active')

    Reflect.deleteProperty(HTMLElement.prototype, 'animate')
    await quiet(table(2).rows[0])
  })
})

describe('growIn', () => {
  it('unrolls the row top-down while the rows below come down from where they stood — no fill', () => {
    const { rows } = table(3)
    growIn(rows[1])
    expect(on(rows[0])).toEqual([])
    expect(on(rows[1])[0].frames).toEqual([{ clipPath: HIDDEN, offset: 0 }, { clipPath: SHOWN, offset: 1 }])
    expect(on(rows[1])[0].options).toEqual(GLIDE)
    expect(on(rows[2])[0].frames).toEqual([{ translate: '0px -40px' }, { translate: '0px 0px' }])
    expect(on(rows[2])[0].options).toEqual({ ...GLIDE, composite: 'add' })
  })

  it('leaves a detached row alone', () => {
    const row = document.createElement('tr')
    boxes.set(row, { top: 0, left: 0, height: 40 })
    growIn(row)
    expect(made).toEqual([])
  })
})

describe('armGrowIn', () => {
  it('grows the row in the microtask it is added, found by selector', async () => {
    const { body } = table(2)
    armGrowIn('[data-id="7"]')
    const row = document.createElement('tr')
    row.dataset.id = '7'
    boxes.set(row, { top: 180, left: 20, height: 40 })
    body.prepend(row)
    expect(made).toEqual([]) // not yet: the observer's microtask
    await flush()
    expect(on(row)[0].frames).toEqual(wipeFrames([40], 0, 'in'))
    expect(on(row)[0].options).toEqual(GLIDE)
  })

  it('takes a finder, and never counts an element it already answered with', async () => {
    const { body, rows } = table(2)
    const fallback = rows[1]
    let restored: HTMLElement | null = null
    armGrowIn(() => restored ?? fallback)
    rows[0].remove() // a mutation that leaves the finder on its first answer
    await flush()
    expect(made).toEqual([])
    restored = document.createElement('tr')
    boxes.set(restored, { top: 100, left: 20, height: 40 })
    body.prepend(restored)
    await flush()
    expect(on(restored)).toHaveLength(1)
  })

  it('ignores an element that was there all along, even once it matches', async () => {
    const { rows } = table(2)
    let match: HTMLElement | null = null
    armGrowIn(() => match)
    match = rows[0]
    rows[1].remove()
    await flush()
    expect(made).toEqual([])
  })

  it('holds a row that arrives under a dialog rolled up, and grows it once the last layer goes', async () => {
    const { body, rows } = table(1)
    const layer = document.createElement('div')
    layer.className = 'dialog-layer'
    const ghost = document.createElement('div')
    ghost.className = 'dialog-layer is-leaving'
    document.body.append(layer)
    armGrowIn('#added')
    const row = document.createElement('tr')
    row.id = 'added'
    boxes.set(row, { top: 100, left: 20, height: 40 })
    boxes.set(rows[0], { top: 140, left: 20, height: 40 })
    body.prepend(row)
    await flush()
    const held = [...on(row), ...on(rows[0])]
    expect(held).toHaveLength(2)
    for (const animation of held) {
      expect(animation.pause).toHaveBeenCalled()
      expect(animation.options.fill).toBe('both')
    }
    expect(on(row)[0].frames).toEqual(wipeFrames([40], 0, 'in'))
    expect(on(rows[0])[0].frames).toEqual([{ translate: '0px -40px' }, { translate: '0px 0px' }])
    // The dialog gives way to its exit copy: still under the dim.
    layer.replaceWith(ghost)
    await flush()
    expect(made).toHaveLength(2)
    ghost.remove()
    await flush()
    for (const animation of held) expect(animation.cancel).toHaveBeenCalled()
    const grown = live(row)
    expect(grown).toHaveLength(1)
    expect(grown[0].pause).not.toHaveBeenCalled()
    expect(grown[0].options).toEqual(GLIDE)
    expect(live(rows[0])[0].options).toEqual({ ...GLIDE, composite: 'add' })
  })

  it('drops a hold whose row leaves during it: its add undone from the toast, the dialog still open', async () => {
    const { body, rows } = table(1)
    const layer = document.createElement('div')
    layer.className = 'dialog-layer'
    document.body.append(layer)
    armGrowIn('#undone')
    const row = document.createElement('tr')
    row.id = 'undone'
    boxes.set(row, { top: 100, left: 20, height: 40 })
    boxes.set(rows[0], { top: 140, left: 20, height: 40 })
    body.prepend(row)
    await flush()
    const held = [...on(row), ...on(rows[0])]
    expect(held).toHaveLength(2)
    row.remove()
    await flush()
    for (const animation of held) expect(animation.cancel).toHaveBeenCalled()
    expect(live(rows[0])).toEqual([]) // the row below keeps no room for it
    layer.remove()
    await flush()
    expect(made).toHaveLength(2) // and nothing grows once the dialog goes
  })

  it('grows a row inside the dialog at once (the budget editor keeps its history there)', async () => {
    const layer = document.createElement('div')
    layer.className = 'dialog-layer'
    const list = document.createElement('ul')
    layer.append(list)
    document.body.append(layer)
    armGrowIn('#inside')
    const row = document.createElement('li')
    row.id = 'inside'
    boxes.set(row, { top: 100, left: 20, height: 30 })
    list.append(row)
    await flush()
    expect(on(row)[0].pause).not.toHaveBeenCalled()
    expect(on(row)[0].options).toEqual(GLIDE)
  })

  it('gives up after its timeout, and its disarm drops a hold', async () => {
    const { body } = table(1)
    armGrowIn('#late', { timeoutMs: 0 })
    await flush()
    const late = document.createElement('tr')
    late.id = 'late'
    boxes.set(late, { top: 100, left: 20, height: 40 })
    body.append(late)
    await flush()
    expect(made).toEqual([])

    const layer = document.createElement('div')
    layer.className = 'dialog-layer'
    document.body.append(layer)
    const disarm = armGrowIn('#held')
    const held = document.createElement('tr')
    held.id = 'held'
    boxes.set(held, { top: 140, left: 20, height: 40 })
    body.append(held)
    await flush()
    expect(on(held)[0].pause).toHaveBeenCalled()
    disarm()
    expect(on(held)[0].cancel).toHaveBeenCalled()
    layer.remove()
    await flush()
    expect(on(held)).toHaveLength(1) // released into nothing: the hold was dropped
  })

  it('arms nothing under reduced motion or without animate', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const { body } = table(1)
    armGrowIn('#quiet')
    const row = document.createElement('tr')
    row.id = 'quiet'
    body.append(row)
    await flush()
    expect(made).toEqual([])
    vi.unstubAllGlobals()
    Reflect.deleteProperty(HTMLElement.prototype, 'animate')
    expect(armGrowIn('#quiet')).toBeTypeOf('function')
  })
})

describe('cancelRowMotion', () => {
  it("cancels this module's animations on the element, and only those", () => {
    const { rows } = table(2)
    collapseOut(rows[0])
    const other = rows[1].animate([{ opacity: 0 }, { opacity: 1 }], { id: 'customize-reflow', duration: 120 }) as unknown as FakeAnimation
    cancelRowMotion(rows[1])
    expect(on(rows[1]).find((animation) => animation.id === ROW_MOTION_ID)?.playState).toBe('idle')
    expect(other.playState).toBe('running')
  })
})
