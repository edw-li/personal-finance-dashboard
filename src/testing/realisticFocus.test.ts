import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installRealisticFocus } from './realisticFocus'

let restore: () => void = () => {}
beforeEach(() => { restore = installRealisticFocus() })
afterEach(() => {
  restore()
  document.body.innerHTML = ''
})

describe('installRealisticFocus', () => {
  it('refuses the caret to a detached, inert or hidden element and leaves it where it was', () => {
    document.body.innerHTML =
      '<button id="here">Here</button><div inert><button id="inert">Inert</button></div>' +
      '<div hidden><button id="hidden">Hidden</button></div>'
    const here = document.getElementById('here') as HTMLElement
    here.focus()
    for (const id of ['inert', 'hidden']) {
      ;(document.getElementById(id) as HTMLElement).focus()
      expect(document.activeElement).toBe(here)
    }
    document.createElement('button').focus()
    expect(document.activeElement).toBe(here)
  })

  it('focuses a live element as before, and the restore puts jsdom back', () => {
    document.body.innerHTML = '<button id="a">A</button><div hidden><button id="b">B</button></div>'
    ;(document.getElementById('a') as HTMLElement).focus()
    expect(document.activeElement?.id).toBe('a')
    restore()
    restore = () => {}
    ;(document.getElementById('b') as HTMLElement).focus()
    expect(document.activeElement?.id).toBe('b')
  })
})
