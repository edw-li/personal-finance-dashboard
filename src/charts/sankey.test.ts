import { describe, expect, it } from 'vitest'
import { MOTION } from './motion'
import { SANKEY_MARKS, claimNodeName, describeLinks, linkDescription, makeSankeyTooltipFormatter, sankeyCsv } from './sankey'
import type { SankeyLink, SankeyNode } from './sankey'
import { INK } from './theme'
import { isGrammarTooltip } from './tooltip'

describe('claimNodeName', () => {
  it('passes a free name through and registers it as taken', () => {
    const taken = new Set(['Net pay'])
    expect(claimNodeName('Rent', taken)).toBe('Rent')
    expect(taken.has('Rent')).toBe(true)
  })

  it('suffixes a collision visibly and keeps every claim unique', () => {
    const taken = new Set(['Taxes'])
    expect(claimNodeName('Taxes', taken)).toBe('Taxes (spending)')
    // A pathological second collision still resolves — uniqueness is the contract that
    // keeps echarts alive (duplicate names crash sankey setOption, 2026-08-25 incident).
    expect(claimNodeName('Taxes', taken)).toBe('Taxes (spending 2)')
    expect(taken.size).toBe(3)
  })
})

const NODES: SankeyNode[] = [
  { name: 'Net pay', value: 5000, itemStyle: { color: '#8b93a3' } },
  { name: '<b>Rent</b>', value: 2000, itemStyle: { color: '#3987e5' } },
]
const LINKS: SankeyLink[] = [{ source: 'Net pay', target: '<b>Rent</b>', value: 2000 }]

describe('SANKEY_MARKS', () => {
  it('pins the shared mark spec both flow charts wear (spec §2)', () => {
    expect(SANKEY_MARKS.type).toBe('sankey')
    expect(SANKEY_MARKS.orient).toBe('horizontal')
    expect(SANKEY_MARKS.nodeWidth).toBe(12)
    // 14: adjacent label centers sit ≥ one nodeGap apart, and 14 > the 12px label —
    // the geometric fix for labels printing over each other on tiny adjacent nodes
    // (2026-08-25 /paycheck report; labelLayout does not apply to sankey, probe-proven).
    expect(SANKEY_MARKS.nodeGap).toBe(14)
    expect(SANKEY_MARKS.draggable).toBe(false)
    // 0 = vertical node order is DATA order — both builders emit a meaningful order.
    expect(SANKEY_MARKS.layoutIterations).toBe(0)
    expect(SANKEY_MARKS.itemStyle).toEqual({ borderWidth: 0, borderRadius: 2 })
    expect(SANKEY_MARKS.lineStyle).toEqual({ color: 'source', opacity: 0.3 })
    expect(SANKEY_MARKS.emphasis).toEqual({ focus: 'adjacency' })
    expect(SANKEY_MARKS.label).toEqual({ color: INK })
    // A sankey's own defaultOption (1000ms 'linear') out-ranks the theme's top-level clock,
    // so the marks both flow builders spread must restate the house block themselves.
    expect(SANKEY_MARKS).toMatchObject(MOTION)
  })
})

describe('makeSankeyTooltipFormatter', () => {
  const format = makeSankeyTooltipFormatter(NODES, LINKS)

  it('formats a node from the closed-over map, name escaped', () => {
    const html = format({ dataType: 'node', name: '<b>Rent</b>' })
    expect(html).toContain('$2,000.00')
    expect(html).toContain('&lt;b&gt;Rent&lt;/b&gt;')
    expect(html).not.toContain('<b>')
  })

  it('formats an edge from the closed-over map, both endpoints escaped', () => {
    const html = format({ dataType: 'edge', data: { source: 'Net pay', target: '<b>Rent</b>' } })
    expect(html).toContain('$2,000.00')
    expect(html).toContain('Net pay')
    expect(html).toContain('&lt;b&gt;Rent&lt;/b&gt;')
    expect(html).not.toContain('<b>')
  })

  it('never invents a value: unknown identities and junk params answer empty', () => {
    expect(format({ dataType: 'node', name: 'nope' })).toBe('')
    expect(format({ dataType: 'edge', data: { source: 'a', target: 'b' } })).toBe('')
    expect(format({ dataType: 'edge' })).toBe('')
    expect(format(null)).toBe('')
    // echarts hands item-trigger formatters a lone object, but tolerate the array form.
    expect(format([{ dataType: 'node', name: 'Net pay' }])).toContain('$5,000.00')
  })
})

// The explain dialog's words for a link (2026-12-09 dialog surfaces spec §5.1): what part of its
// source it is, then the target's own description — one sentence pattern for all three builders.
describe('linkDescription / describeLinks', () => {
  it('says what part of its source a link is, then what its target is', () => {
    expect(linkDescription('Net pay', 'Rent', 'What went to Rent in the month.')).toBe(
      'Part of Net pay that goes to Rent. What went to Rent in the month.',
    )
    // A target with no words of its own: the lead alone.
    expect(linkDescription('Net pay', 'Rent', undefined)).toBe('Part of Net pay that goes to Rent.')
    expect(linkDescription('Net pay', 'Rent', '')).toBe('Part of Net pay that goes to Rent.')
  })

  it('describes every link off the node it reaches, keeping every other field and the builder’s own links', () => {
    const nodes: SankeyNode[] = [
      { name: 'Net pay', value: 5000, itemStyle: { color: '#8b93a3' }, kind: 'net_pay', description: 'The take-home.' },
      // Plain text: a user's name stays as typed here — the tooltip escapes it, React escapes it.
      { name: '<b>Rent</b>', value: 2000, itemStyle: { color: '#3987e5' }, kind: 'category', description: 'What went to <b>Rent</b>.' },
    ]
    const links: SankeyLink[] = [{ source: 'Net pay', target: '<b>Rent</b>', value: 2000 }]
    expect(describeLinks(nodes, links)).toEqual([
      {
        source: 'Net pay',
        target: '<b>Rent</b>',
        value: 2000,
        description: 'Part of Net pay that goes to <b>Rent</b>. What went to <b>Rent</b>.',
      },
    ])
    expect(links).toEqual([{ source: 'Net pay', target: '<b>Rent</b>', value: 2000 }])
    // A link into a node the list does not hold still gets its lead.
    expect(describeLinks([], links)[0].description).toBe('Part of Net pay that goes to <b>Rent</b>.')
  })
})

describe('sankey grammar conformance', () => {
  it('brands its formatter and exports nodes + links as one table', () => {
    const nodes = [{ name: 'Net pay', value: 6000, itemStyle: { color: '#000000' } }]
    const links = [{ source: 'Net pay', target: 'Rent', value: 2000 }]
    expect(isGrammarTooltip(makeSankeyTooltipFormatter(nodes, links))).toBe(true)
    expect(sankeyCsv(nodes, links)).toEqual({
      headers: ['Kind', 'Source', 'Target', 'Value'],
      rows: [
        ['node', 'Net pay', '', '6000.00'],
        ['link', 'Net pay', 'Rent', '2000.00'],
      ],
    })
  })
})
