import { describe, expect, it } from 'vitest'
import {
  AWARDS,
  ESPP,
  ESPP_PART,
  LEFT_OFF,
  MISSING,
  NEEDS_CHOICE,
  OWN,
  PLAN,
  REPORTED,
  REST_NO_COST,
  REST_PART,
  STAND_IN,
  TAXABLE,
  TYPED,
  TYPED_MULTI,
  TYPED_SINGLE,
  group,
  link,
} from '../../testing/positionsFixtures'
import { formatInstantDate } from '../../utils/format'
import {
  costFollow,
  costSourceLine,
  countWords,
  hasOwnFigure,
  headingStatus,
  isSingleUndatedBuy,
  lapseDay,
  lapseSentence,
  leftOutSentence,
  nameLines,
  newAccountNote,
  noteLines,
  ownTag,
  reviewPath,
  rowLabel,
  sharesFollow,
  sharesLines,
} from './positionWords'

describe('an account heading (spec §10.1)', () => {
  it('says a typed account is typed by you', () => {
    expect(headingStatus(null)).toEqual({ text: 'Typed by you', tone: 'plain', when: null })
  })

  it('says a current link is up to date, from whom, and when it was read', () => {
    const status = headingStatus(TAXABLE.link)
    expect(status.text).toBe('Up to date · Example Brokerage')
    expect(status.tone).toBe('ok')
    expect(status.when).toMatch(/^read (today|yesterday|on .+) at /)
    expect(headingStatus(link({ read_at: null })).when).toBeNull()
  })

  it('names the two accounts of an awards link by what divides them', () => {
    expect(headingStatus(ESPP.link).text).toBe('Up to date · ESPP lots')
    expect(headingStatus(link({ role: 'rest' })).text).toBe('Up to date · Example Brokerage less ESPP')
  })

  it('warns, with no tick, when the last read is old or the link is paused', () => {
    expect(headingStatus(PLAN.link)).toEqual({
      text: `Last read ${formatInstantDate('2026-12-12T14:00:00Z')} · Example Brokerage`,
      tone: 'warn',
      when: null,
    })
    expect(headingStatus(link({ status: 'stale', read_at: null })).text).toBe('Last read never · Example Brokerage')
    expect(headingStatus(AWARDS.link)).toEqual({
      text: 'Paused · The books were restored from a snapshot. Review this link to start it again.',
      tone: 'warn',
      when: null,
    })
    expect(headingStatus(link({ status: 'paused', detail: null })).text).toBe('Paused')
  })

  it('counts the holdings, those left off only when there are some, and their cost', () => {
    expect(countWords(TAXABLE)).toBe('2 holdings (1 left off) · cost $696.00')
    expect(countWords(ESPP)).toBe('1 holding · cost $3,400.00')
  })

  it('links a linked account to its review on Connections', () => {
    expect(reviewPath(link())).toBe('/connections?portfolio=9')
  })
})

describe('the note row (spec §10.1)', () => {
  it('says the cash position is left off, and why plan funds are shown as public ones', () => {
    expect(leftOutSentence(TAXABLE.left_out[0])).toBe(
      "CASHX, the account's cash position ($250.00), is left off the page.",
    )
    expect(noteLines(TAXABLE)).toEqual(["CASHX, the account's cash position ($250.00), is left off the page."])
    expect(noteLines(PLAN)).toEqual([
      "The plan's funds have no public quote, so each is shown as the public fund it tracks.",
      'Example Plan Fund Two has no public ticker of its own: choose what to show it as under Edit.',
    ])
  })

  it('names every holding that needs a choice, and says nothing for an account with nothing to say', () => {
    const two = group({ left_out: [], rows: [NEEDS_CHOICE, { ...NEEDS_CHOICE, key: 'p22', name: 'Example Plan Fund Three' }] })
    expect(noteLines(two)).toEqual([
      '2 holdings have no public ticker of their own (Example Plan Fund Two, Example Plan Fund Three): choose what to show each as under Edit.',
    ])
    expect(noteLines(TYPED)).toEqual([])
  })
})

describe('a linked line (spec §10.1)', () => {
  it('says under the name what is particular about it', () => {
    expect(nameLines(REPORTED, TAXABLE.link)).toEqual([])
    expect(nameLines(STAND_IN, PLAN.link)).toEqual(['stands in for Example Plan Fund One (PLN1)'])
    expect(nameLines(OWN, TAXABLE.link)).toEqual(['priced from Example Brokerage until the price feed has it'])
    expect(nameLines(LEFT_OFF, TAXABLE.link)).toEqual(['left off the page'])
    expect(nameLines(MISSING, AWARDS.link)).toEqual(['not listed by Example Brokerage since Dec 16, 2026'])
    expect(nameLines(NEEDS_CHOICE, PLAN.link)).toEqual(['needs a choice: no public ticker to show it as'])
  })

  it('works a stand-in’s shares out of the plan’s units, and award shares out of what is held', () => {
    expect(sharesLines(STAND_IN, PLAN.link)).toEqual(['100 plan units × $15.00', '÷ $50.00 a share'])
    expect(sharesLines(REST_PART, AWARDS.link)).toEqual(['120 at Example Brokerage', '− 80 ESPP'])
    expect(sharesLines(ESPP_PART, ESPP.link)).toEqual([])
    expect(sharesLines(REPORTED, TAXABLE.link)).toEqual([])
  })

  it('says where a cost comes from when it is not the brokerage’s report', () => {
    expect(costSourceLine(REPORTED)).toBeNull()
    expect(costSourceLine(ESPP_PART)).toBe('average paid, from your lots')
    expect(costSourceLine(REST_PART)).toBe('close on each vest day')
    expect(costSourceLine(REST_NO_COST)).toBe('no cost: counted as income')
    expect(costSourceLine(STAND_IN)).toBe('cost carried in dollars')
  })

  it('tags a figure of the reader’s with the day it lapses, or as kept', () => {
    expect(ownTag(OWN.own_shares!)).toBe('yours until Jan 1, 2027')
    expect(ownTag(OWN.own_cost!)).toBe('yours, kept')
    expect(hasOwnFigure(OWN)).toBe(true)
    expect(hasOwnFigure(REPORTED)).toBe(false)
  })

  it('names what each figure follows', () => {
    expect(sharesFollow(REPORTED, TAXABLE.link)).toBe('Example Brokerage')
    expect(sharesFollow(ESPP_PART, ESPP.link)).toBe('your ESPP lots')
    expect(sharesFollow(REST_PART, AWARDS.link)).toBe('Example Brokerage less ESPP')
    expect(costFollow(REPORTED, TAXABLE.link)).toBe('Example Brokerage')
    expect(costFollow(ESPP_PART, ESPP.link)).toBe('your ESPP lots')
    expect(costFollow(REST_NO_COST, AWARDS.link)).toBeNull()
  })

  it('lapses on the 1st of the next month, and says so', () => {
    expect(lapseDay('2026-12-18')).toBe('2027-01-01')
    expect(lapseDay('2026-01-31')).toBe('2026-02-01')
    expect(lapseSentence('2027-01-01', 'Example Brokerage')).toBe(
      'Lasts until Jan 1, 2027: the first read on or after the 1st goes back to following Example Brokerage.',
    )
    expect(lapseSentence('2027-01-01', null)).toBe(
      'Lasts until Jan 1, 2027: the first read on or after the 1st goes back to no cost.',
    )
  })

  it('names a line by its ticker, or its name while it has none', () => {
    expect(rowLabel(REPORTED)).toBe('ACMT')
    expect(rowLabel(NEEDS_CHOICE)).toBe('Example Plan Fund Two')
  })
})

describe('a typed line (spec §10.1)', () => {
  it('is edited here only when one undated buy stands behind it', () => {
    expect(isSingleUndatedBuy(TYPED_SINGLE)).toBe(true)
    expect(isSingleUndatedBuy(TYPED_MULTI)).toBe(false)
    expect(isSingleUndatedBuy({ ...TYPED_SINGLE, transactions: [{ ...TYPED_SINGLE.transactions[0], txn_date: '2026-03-02' }] })).toBe(false)
    expect(isSingleUndatedBuy({ ...TYPED_SINGLE, transactions: [{ ...TYPED_SINGLE.transactions[0], type: 'sell' }] })).toBe(false)
    expect(isSingleUndatedBuy(REPORTED)).toBe(false)
  })

  it('warns that a label the roster does not know becomes a new account', () => {
    expect(newAccountNote('Example Typed', ['Example Typed'], 'Pat')).toBeNull()
    expect(newAccountNote(' ', ['Example Typed'], 'Pat')).toBeNull()
    expect(newAccountNote('Example New', null, 'Pat')).toBeNull()
    expect(newAccountNote('Example New', ['Example Typed'], null)).toBe(
      "New account 'Example New' will be created and assigned to the primary member — re-tag it in Settings → Accounts",
    )
  })
})
