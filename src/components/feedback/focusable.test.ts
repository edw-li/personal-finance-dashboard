import { afterEach, describe, expect, it, vi } from 'vitest'
import { FOCUSABLE, focusEditorField, focusablesIn, tabbablesIn } from './focusable'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('focusablesIn', () => {
  it('lists what can take the caret, in document order — links and quiet buttons included', () => {
    document.body.innerHTML =
      '<div id="root"><a href="/help">help</a><a>no href</a><button id="quiet" aria-disabled="true">Save</button>' +
      '<button disabled>Off</button><input type="hidden"><input id="field"><select disabled></select>' +
      '<textarea id="notes"></textarea><details><summary id="more">More</summary></details>' +
      '<span tabindex="0" id="chip">chip</span><span tabindex="-1">not a stop</span></div>'
    const root = document.getElementById('root') as HTMLElement
    expect(focusablesIn(root).map((el) => el.id || el.textContent)).toEqual([
      'help',
      'quiet',
      'field',
      'notes',
      'more',
      'chip',
    ])
  })

  it('skips anything inside a hidden subtree', () => {
    document.body.innerHTML = '<div id="root"><div hidden><button>Gone</button></div><button>Here</button></div>'
    expect(focusablesIn(document.getElementById('root') as HTMLElement).map((el) => el.textContent)).toEqual(['Here'])
  })

  it('is one selector an element can be matched against', () => {
    const link = document.createElement('a')
    link.href = '/x'
    expect(link.matches(FOCUSABLE)).toBe(true)
    expect(document.createElement('li').matches(FOCUSABLE)).toBe(false)
  })
})

describe('tabbablesIn', () => {
  const ids = (root: string) => tabbablesIn(document.getElementById(root) as HTMLElement).map((el) => el.id)

  it('keeps one stop per radio group: the checked radio, or the first while none is checked', () => {
    document.body.innerHTML =
      '<div id="root"><button id="before">Before</button>' +
      '<input type="radio" name="status" id="single"><input type="radio" name="status" id="joint" checked>' +
      '<input type="radio" name="year" id="y2025"><input type="radio" name="year" id="y2026">' +
      '<input type="radio" id="loose"><button id="after">After</button></div>'
    expect(ids('root')).toEqual(['before', 'joint', 'y2025', 'loose', 'after'])
  })

  it('treats the same name in two forms as two groups', () => {
    document.body.innerHTML =
      '<div id="root"><form><input type="radio" name="kind" id="a1"><input type="radio" name="kind" id="a2"></form>' +
      '<form><input type="radio" name="kind" id="b1"><input type="radio" name="kind" id="b2" checked></form></div>'
    expect(ids('root')).toEqual(['a1', 'b2'])
  })

  it('passes over inert and hidden subtrees, tabindex -1, and a closed details but its summary', () => {
    document.body.innerHTML =
      '<div id="root"><div inert><button id="inert">Inert</button></div><div hidden><button id="hidden">Hidden</button></div>' +
      '<span tabindex="-1" id="minus">Not a stop</span>' +
      '<details><summary id="closed">More</summary><button id="folded">Folded</button></details>' +
      '<details open><summary id="opened">Less</summary><button id="shown">Shown</button></details></div>'
    expect(ids('root')).toEqual(['closed', 'opened', 'shown'])
  })
})

describe('focusEditorField (D5; review round 2, B)', () => {
  it('focuses the field and selects its whole text, input or textarea, so the first keystroke replaces it', () => {
    document.body.innerHTML = '<input id="name" value="Visa"><textarea id="notes">Paid in March</textarea>'
    const name = document.getElementById('name') as HTMLInputElement
    focusEditorField(name)
    expect(document.activeElement).toBe(name)
    expect([name.selectionStart, name.selectionEnd]).toEqual([0, 'Visa'.length])
    const notes = document.getElementById('notes') as HTMLTextAreaElement
    focusEditorField(notes)
    expect(document.activeElement).toBe(notes)
    expect([notes.selectionStart, notes.selectionEnd]).toEqual([0, 'Paid in March'.length])
  })

  it('focuses a select or a checkbox, with nothing to select, and passes the focus options on', () => {
    document.body.innerHTML = '<select id="kind"><option>Card</option></select><input id="on" type="checkbox">'
    const kind = document.getElementById('kind') as HTMLSelectElement
    const focus = vi.spyOn(kind, 'focus')
    focusEditorField(kind, { preventScroll: true })
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(document.activeElement).toBe(kind)
    const on = document.getElementById('on') as HTMLInputElement
    focusEditorField(on)
    expect(document.activeElement).toBe(on)
  })
})
