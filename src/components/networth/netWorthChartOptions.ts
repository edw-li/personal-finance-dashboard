// Pure tooltip/CSV helpers for the net-worth stacked chart — no React, no fetching, no
// theme decisions of their own (historyChartOptions.ts posture). The option itself stays
// in NetWorthPage (it reads page state); only the parts worth unit-testing live here.
import type { EChartsOption } from '../../charts/echarts'
import { personSlot, slotColor } from '../../charts/entities'
import { BAR_MARKS, LINE, OVERLAY_WASH, STACK_WASH, cents, grid, moneyAxis, monthAxis, partialItemStyle, pctAxis } from '../../charts/grammar'
import { FOCUS, legendFor } from '../../charts/legend'
import { GROUP_COLORS, GROUP_LABELS, GROUP_ORDER, INK, MUTED, OTHER_SERIES_COLOR } from '../../charts/theme'
import { MARK_LINE_LABEL, MARK_LINE_STYLE, anchorMonthLabel } from '../../charts/markLine'
import { rangeZoom } from '../../charts/timeZoom'
import type { RangeState } from '../../charts/timeZoom'
import { axisTooltip, itemTooltip } from '../../charts/tooltip'
import type { AccountGroup, NetWorthTimeseries, PersonOut } from '../../types/api'
import type { ExportTable } from '../../utils/download'
import { escapeHtml, formatCurrency, formatCurrencyCompact, formatMonth, formatPct } from '../../utils/format'
import { toneOf } from '../../utils/tone'
import type { Tone } from '../../utils/tone'
import { formatAsOf, provisionalNote } from '../../utils/asOf'
import { rangeDates, snapshotAt } from './snapshotStates'

/** The tooltip head's note on a provisional snapshot (2026-09-23 spec §T7, the T1 words), null on
 *  a final one. Absent lists: every snapshot final. The explain dialog says the same words: the
 *  drill's data carries them (below), and the stack's own month adapter (NetWorthPage) reads this
 *  — the note belongs to the month in every mode, Share % included, where no net-worth line is drawn
 *  to carry it (2026-12-09 dialog surfaces, review minor 3). The Overview's trend reads it for its
 *  tooltip head and its explain note alike (review round 3). */
export function provisionalHead(ts: Pick<NetWorthTimeseries, 'months'> & Partial<Pick<NetWorthTimeseries, 'provisional' | 'recorded_on'>>) {
  return (i: number) => (ts.provisional?.[i] ? provisionalNote(ts.months[i], ts.recorded_on?.[i]) : null)
}

/** The wizard's snapshot notes, drawn as markers riding the net-worth line. One name so
 * the legend, the tooltip branch and the series stay in lockstep (moved verbatim from
 * NetWorthPage). */
export const NOTES_SERIES = 'Notes'

/** The net-worth line's series name. A constant because the drill has to RESERVE it (see
 * stackSeriesNames) — two spellings would let the reservation drift from the series. */
export const NET_WORTH_SERIES = 'Net worth'

/** The stacked chart as a table (2026-08-25 spec §2a): month rows × the seven fixed
 * groups + net worth, verbatim server strings in the palette's own group order. */
export function netWorthCsv(
  ts: Pick<NetWorthTimeseries, 'months' | 'group_totals' | 'net_worth'>,
): ExportTable {
  return {
    headers: ['Month', ...GROUP_ORDER.map((g) => GROUP_LABELS[g]), 'Net worth'],
    rows: ts.months.map((month, i) => [
      month,
      ...GROUP_ORDER.map((g) => ts.group_totals[g][i] ?? ''),
      ts.net_worth[i],
    ]),
  }
}

/** The wedding annotation's shape — narrow on purpose, so the test can read it without
 *  echarts' `any`-ish option types. */
export interface MarriageMarkLine {
  silent: true
  symbol: 'none'
  lineStyle: { color: string; width: number; type: 'dashed' }
  label: { show: true; formatter: string; position: 'insideEndTop'; color: string; fontSize: number }
  data: { xAxis: string }[]
}

/**
 * A dashed vertical rule on the trend at the marriage month (household spec §6). The step
 * at that boundary is REAL — partner history starts fresh there, by decision — so it has to
 * read as intentional rather than as a data glitch.
 *
 * The anchor rule lives in charts/markLine.ts (shared with the projection's retirement
 * rules): a formatMonth LABEL rather than an ISO date, falling forward through a gap, and
 * undefined for a wedding later than every snapshot.
 */
export function marriageMarkLine(
  months: string[],
  marriageDate: string | null | undefined,
): MarriageMarkLine | undefined {
  const anchor = anchorMonthLabel(months, marriageDate)
  if (anchor === undefined) return undefined
  return {
    silent: true,
    symbol: 'none',
    lineStyle: { ...MARK_LINE_STYLE },
    label: { ...MARK_LINE_LABEL, formatter: 'Married' },
    data: [{ xAxis: anchor }],
  }
}

// ── The stack, lifted out of NetWorthPage onto the grammar (charts C2) ───────────────────

export type StackMode = 'group' | 'owner' | 'share'

/** The Stack-by control's options, in the order the card shows them. */
export const STACK_MODES: { value: StackMode; label: string }[] = [
  { value: 'group', label: 'By group' },
  { value: 'owner', label: 'By owner' },
  { value: 'share', label: 'Share %' },
]

const ASSET_GROUPS = GROUP_ORDER.filter((g): g is AccountGroup => g !== 'liability')
const ASSET_LABELS = ASSET_GROUPS.map((g) => GROUP_LABELS[g])

/** F2: liabilities are DRAWN only when they are at least 1% of assets at the latest month —
 *  a −$300 balance under $600K of assets is a hairline nobody can read, and its legend entry
 *  costs a row. The series still rides the option (zero-width) so the tooltip keeps its row. */
export function liabilitiesMaterial(ts: Pick<NetWorthTimeseries, 'months' | 'group_totals'>): boolean {
  const last = ts.months.length - 1
  if (last < 0) return false
  const assets = ASSET_GROUPS.reduce((sum, g) => sum + Number(ts.group_totals[g][last] ?? 0), 0)
  const liabilities = Math.abs(Number(ts.group_totals.liability[last] ?? 0))
  return assets <= 0 ? liabilities > 0 : liabilities >= assets * 0.01
}

export interface NetWorthStackInput {
  ts: NetWorthTimeseries
  mode: StackMode
  /** The household roster (any order) — colours follow the HOUSEHOLD slot, not the response. */
  people: readonly PersonOut[]
  marriageDate: string | null
  range: RangeState
  /** The page's mirrored legend picks (legendselectchanged → state → here). */
  selected: Record<string, boolean>
}

/**
 * The page's first chart: asset groups stacked to their total with liabilities and net worth
 * as their own lines (By group), the same total split per owner (By owner), or each group's
 * share of that month's assets on a 0–100% axis (Share %). Lifted from NetWorthPage's
 * `stackedOption` memo; F2/F7/§8/§9 name every byte that differs from that memo.
 */
export function netWorthStackOption({
  ts,
  mode,
  people,
  marriageDate,
  range,
  selected,
}: NetWorthStackInput): EChartsOption | null {
  if (ts.months.length === 0) return null
  const labels = ts.months.map(formatMonth)
  // The annotation layer: one marker per NOTED month, sitting on the net-worth line at that
  // month's value. `(ts.notes ?? [])` is stale-deploy armor, as on the page it came from.
  const noted = ts.months
    .map((_, i) => ({ label: labels[i], value: Number(ts.net_worth[i]), note: (ts.notes ?? [])[i] }))
    .filter((p): p is { label: string; value: number; note: string } => !!p.note)
  const marriageMark = marriageMarkLine(ts.months, marriageDate)
  const material = liabilitiesMaterial(ts)

  const stackMember = (name: string, stack: string, color: string, data: (number | null)[]) => ({
    name,
    type: 'line' as const,
    triggerEvent: true,
    stack,
    symbol: 'none' as const,
    ...STACK_WASH,
    ...FOCUS,
    color,
    data,
  })

  // A provisional snapshot — balances typed before their 1st (2026-09-23 spec §T7) — is a point
  // that will move: the partial look on the net-worth line (the faded form: a hatch says nothing
  // on an 8px dot), and the tooltip head says why.
  const provisional = ts.provisional ?? []
  const headNote = provisionalHead(ts)
  const netWorthLine = {
    ...LINE,
    name: NET_WORTH_SERIES,
    lineStyle: { width: 2.5 },
    color: INK,
    z: 10,
    // The provisional point is the line's one symbol: never culled when the month axis thins its
    // labels (echarts' showAllSymbol 'auto' — from about 81 points here; code review I1).
    ...(provisional.some(Boolean) ? { showAllSymbol: true } : {}),
    endLabel: {
      show: true,
      color: INK,
      fontWeight: 600,
      formatter: (params: { value?: unknown }) => formatCurrencyCompact(params.value as number),
    },
    // The wedding rule rides the net-worth line: one annotation, on the series present in
    // both money modes.
    ...(marriageMark ? { markLine: marriageMark } : {}),
    data: ts.net_worth.map((value, i) =>
      provisional[i]
        ? { value: Number(value), symbol: 'circle', symbolSize: 8, itemStyle: partialItemStyle(INK, false) }
        : Number(value),
    ),
  }

  const notesSeries =
    noted.length > 0
      ? [
          {
            name: NOTES_SERIES,
            // Plain scatter, not effectScatter: a note is history; the ripple is the live
            // ping's reserved signal. Diamond + MUTED = identity by SHAPE, an annotation
            // layer rather than a fourth data hue.
            type: 'scatter' as const,
            symbol: 'diamond' as const,
            symbolSize: 9,
            color: MUTED,
            itemStyle: { borderColor: INK, borderWidth: 1 },
            emphasis: { itemStyle: { borderColor: INK } },
            z: 11,
            data: noted.map((p) => ({ value: [p.label, p.value], note: p.note })),
          },
        ]
      : []

  const noteLines = (p: { data?: unknown }) => [
    escapeHtml((p.data as { note?: string } | undefined)?.note ?? ''),
  ]

  if (mode === 'share') {
    const assetsPerMonth = ts.months.map((_, i) =>
      ASSET_GROUPS.reduce((sum, g) => sum + Number(ts.group_totals[g][i] ?? 0), 0),
    )
    const series = ASSET_GROUPS.map((g) =>
      stackMember(
        GROUP_LABELS[g],
        'share',
        GROUP_COLORS[g],
        ts.group_totals[g].map((v, i) => (assetsPerMonth[i] > 0 ? Number(v) / assetsPerMonth[i] : null)),
      ),
    )
    return {
      dataZoom: rangeZoom(rangeDates(ts), range),
      grid: grid('endLabel'),
      legend: legendFor(series.length, selected),
      tooltip: axisTooltip({ unit: 'percent', groups: ASSET_LABELS, totalLabel: false, headNote }),
      xAxis: monthAxis(labels),
      yAxis: pctAxis({ floor: 0, ceiling: 1 }),
      series,
    }
  }

  const stacked =
    mode === 'owner'
      ? (ts.owner_series ?? []).map((s) => ({
          ...stackMember(
            s.name ?? 'Joint',
            'owner',
            slotColor(personSlot(people, s.person_id)),
            s.values.map(Number),
          ),
          // Owner columns are NET and one can go negative; 'samesign' would park it on the
          // baseline and the stack would stop meeting the net-worth line.
          stackStrategy: 'all' as const,
        }))
      : [
          ...ASSET_GROUPS.map((g) =>
            stackMember(GROUP_LABELS[g], 'assets', GROUP_COLORS[g], ts.group_totals[g].map(Number)),
          ),
          {
            ...stackMember(GROUP_LABELS.liability, '', GROUP_COLORS.liability, ts.group_totals.liability.map(Number)),
            stack: undefined,
            // Not a member of the stack: it lies across the asset bands from zero, so it keeps the
            // see-through wash and its own edge (grammar.ts OVERLAY_WASH).
            ...OVERLAY_WASH,
            ...(material ? {} : { lineStyle: { width: 0 }, areaStyle: { opacity: 0 }, showSymbol: false }),
          },
        ]
  const series = [...stacked, netWorthLine, ...notesSeries]
  const shown = series.map((s) => s.name)
  return {
    // Windowed, not sliced: dataZoom keeps the whole series loaded so a chip flip never
    // refetches, and the y-axis re-scales to the visible window. The chips cut on the dates the
    // balances describe (2026-09-23 spec §T7): identical to the month keys for final snapshots,
    // while an early Jan 1 typed on Dec 28 stays in the old year's YTD.
    dataZoom: rangeZoom(rangeDates(ts), range),
    grid: grid('endLabel'),
    legend: {
      ...legendFor(series.length, selected),
      // Immaterial liabilities leave the legend (F2) but not the option — see above.
      ...(mode === 'group' && !material ? { data: shown.filter((n) => n !== GROUP_LABELS.liability) } : {}),
    },
    tooltip: axisTooltip({
      unit: 'money',
      // Owner columns sum to the net-worth row, so an Assets subtotal would print the same
      // number twice: no groups (and no total) in owner mode.
      groups: mode === 'group' ? ASSET_LABELS : [],
      totalLabel: 'Assets',
      annotationSeries: [NOTES_SERIES],
      annotations: noteLines,
      headNote,
    }),
    xAxis: monthAxis(labels),
    // F2: the floor is zero unless the data goes below it — a stack whose axis starts at a
    // six-figure minimum makes a dip read as a collapse.
    yAxis: { ...moneyAxis(), min: (extent: { min: number }) => Math.min(0, extent.min) },
    series,
  }
}

export interface DrillPick {
  accountId: number
  /** The palette slot assigned when the account was picked — colour follows the entity. */
  slot: number
}

/**
 * Every series name the STACK above the drill can put on screen, in any mode: the seven
 * group labels, the net-worth line, the notes layer, and the owner columns (each person's
 * name, plus 'Joint' for the null-person row).
 *
 * Why the drill has to know them: both cards ride ONE echarts connect group
 * (`group="net-worth"`, so the zoom windows stay locked), and echarts 6 relays every
 * action across a connect group — `legendselectchanged` included. Series are matched BY
 * NAME, so a drill legend click on an account literally named "Cash" toggles the stack's
 * Cash series too. Per-chart legend maps on the page stop the page's own mirroring; they
 * cannot stop echarts' relay. Only distinct NAMES can.
 */
function stackSeriesNames(ts: Pick<NetWorthTimeseries, 'owner_series'>): Set<string> {
  return new Set<string>([
    ...GROUP_ORDER.map((g) => GROUP_LABELS[g]),
    NET_WORTH_SERIES,
    NOTES_SERIES,
    // `?? []` is stale-deploy armor, as everywhere owner_series is read; `?? 'Joint'`
    // matches the owner stack's own label for the null-person row.
    ...(ts.owner_series ?? []).map((s) => s.name ?? 'Joint'),
  ])
}

/** claimNodeName's pattern (charts/sankey.ts, where a colliding CATEGORY name would crash
 *  the sankey) with an account-shaped suffix: a picked account named "Cash" draws as
 *  "Cash (account)" so it can never share a name with a stack series — or with another
 *  pick, since `taken` grows as the drill is walked. */
function claimSeriesName(name: string, taken: Set<string>): string {
  let candidate = name
  if (taken.has(candidate)) candidate = `${name} (account)`
  let n = 2
  while (taken.has(candidate)) candidate = `${name} (account ${n++})`
  taken.add(candidate)
  return candidate
}

/** The drill's series names in pick order, claimed against the stack's (above). One helper
 *  so the chart's legend and the CSV's headers can never disagree about a name. */
function drillNames(
  ts: Pick<NetWorthTimeseries, 'accounts' | 'owner_series'>,
  drill: DrillPick[],
): string[] {
  const nameById = new Map(ts.accounts.map((a) => [a.id, a.name]))
  const taken = stackSeriesNames(ts)
  return drill.map((d) => claimSeriesName(nameById.get(d.accountId) ?? String(d.accountId), taken))
}

export interface NetWorthDrillInput {
  ts: NetWorthTimeseries
  drill: DrillPick[]
  range: RangeState
  selected: Record<string, boolean>
}

/** A provisional snapshot on a drill line (2026-09-23 spec §T7): the lines draw their dots on
 *  hover only — `showSymbol: false` hides every at-rest symbol, a per-point one included — so the
 *  point is a silent marker ON the line. The value stays on the line (a real balance, only
 *  early); the partial look (the faded form: a hatch says nothing on an 8px dot) says it will
 *  move. Undefined when no provisional month has a value on this line. */
function provisionalMarker(
  ts: Pick<NetWorthTimeseries, 'months'> & Partial<Pick<NetWorthTimeseries, 'provisional'>>,
  values: readonly (number | null)[],
  color: string,
) {
  const data = ts.months.flatMap((month, i) => {
    const value = values[i]
    if (!ts.provisional?.[i] || value === null || value === undefined) return []
    // The category the month axis prints — the marker's x is the same label.
    const label = formatMonth(month)
    return [{ name: label, coord: [label, value] as [string, number] }]
  })
  if (data.length === 0) return undefined
  return {
    silent: true as const,
    symbol: 'circle' as const,
    symbolSize: 8,
    itemStyle: partialItemStyle(color, false),
    label: { show: false as const },
    data,
  }
}

/** Individual account balances over time — up to eight picks on their own slots. Aligned
 *  with the stack above it (F8: same `endLabel` grid, same month axis, one `group`). */
export function netWorthDrillOption({ ts, drill, range, selected }: NetWorthDrillInput): EChartsOption | null {
  if (drill.length === 0 || ts.months.length === 0) return null
  const byId = new Map(ts.series.map((s) => [s.account_id, s.values]))
  const names = drillNames(ts, drill)
  const headNote = provisionalHead(ts)
  return {
    dataZoom: rangeZoom(rangeDates(ts), range),
    grid: grid('endLabel'),
    legend: legendFor(drill.length, selected),
    // The provisional snapshot says why on hover here too (2026-09-23 spec §T7).
    tooltip: axisTooltip({ unit: 'money', headNote }),
    xAxis: monthAxis(ts.months.map(formatMonth)),
    yAxis: moneyAxis(),
    series: drill.map(({ accountId, slot }, i) => {
      const values = (byId.get(accountId) ?? []).map((v) => (v === null ? null : Number(v)))
      const marker = provisionalMarker(ts, values, slotColor(slot))
      return {
        ...LINE,
        name: names[i],
        // Circles on hover only: the line is the data, the dots are the hover affordance.
        symbol: 'circle' as const,
        symbolSize: 8,
        showSymbol: false,
        color: slotColor(slot),
        connectNulls: false,
        // A provisional balance draws where it did; its datum carries the head's words, which the
        // explain dialog's generic adapter reads as a note (review minor 3).
        data: values.map((value, index) => {
          const note = value === null ? null : headNote(index)
          return note === null ? value : { value, explainNote: note }
        }),
        ...(marker === undefined ? {} : { markPoint: marker }),
      }
    }),
  }
}

/** The drill-down as a table (F12): month rows × the picked accounts, verbatim strings.
 *  Headers carry the CLAIMED names (drillNames) so the export reads back exactly as the
 *  chart's legend does — including the ' (account)' suffix on a colliding name. */
export function netWorthDrillCsv(ts: NetWorthTimeseries, drill: DrillPick[]): ExportTable {
  const byId = new Map(ts.series.map((s) => [s.account_id, s.values]))
  return {
    headers: ['Month', ...drillNames(ts, drill)],
    rows: ts.months.map((month, i) => [month, ...drill.map((d) => byId.get(d.accountId)?.[i] ?? '')]),
  }
}


// ── "What moved": contribution bars (2026-09-06 spec §4) ────────────────────────────────
/** Which entity the bars measure. */
export type MoversMode = 'group' | 'account'
export const MOVERS_MODES: { value: MoversMode; label: string }[] = [{ value: 'group', label: 'Groups' }, { value: 'account', label: 'Accounts' }]

/** One bar: what moved, by how much, in whose colour. `groupLabel` is null only for the
 *  folded remainder; `share` is the bar's part of the month's net change, null whenever that
 *  share would not be readable (see SHARE_FLOOR). */
export interface Mover { label: string; groupLabel: string | null; delta: number; color: string; share: number | null }
/** A bar before its share is judged: the verdict needs the whole sorted set, so it cannot be
 *  decided while the rows are still being built. */
type MoverBar = Omit<Mover, 'share'>

/** A missing column is zero, not NaN: an account that starts mid-history still moved the total. */
const num = (value: string | null | undefined): number => (value == null ? 0 : Number(value))
/** Accounts mode draws the ten largest movers and folds the rest into one row. */
const MAX_ACCOUNT_MOVERS = 10
/** A share is only worth printing when the month's NET change is comparable to the moves that
 *  made it. A +$10 month built from a +$10,000 and a −$9,990 would otherwise say
 *  "100000% of the change" — arithmetic, not information. Below this fraction of the largest
 *  single mover every share goes blank, exactly as on a month that netted to zero. */
const SHARE_FLOOR = 0.05

/** The tail past the cap as one row. A TAIL, not a mover: last even when its sum outweighs the
 *  tenth bar, and dropped when it cancels to zero (the rule every other row follows). */
function foldTail(rows: MoverBar[]): MoverBar[] {
  const kept = rows.slice(0, MAX_ACCOUNT_MOVERS)
  const folded = cents(rows.slice(MAX_ACCOUNT_MOVERS).reduce((sum, r) => sum + r.delta, 0))
  return folded === 0 ? kept : [...kept, { label: 'Other accounts', groupLabel: null, delta: folded, color: OTHER_SERIES_COLOR }]
}

/** The movers between index−1 and index, largest first. Empty when there is nothing to
 *  compare with and when nothing moved — both render the card's empty sentence. Ties keep
 *  source order: Array.prototype.sort is stable, so GROUP_ORDER breaks them. */
export function netWorthMovers(ts: NetWorthTimeseries, index: number, mode: MoversMode): Mover[] {
  if (index < 1 || index >= ts.months.length) return []
  const net = cents(num(ts.net_worth[index]) - num(ts.net_worth[index - 1]))
  const rows: MoverBar[] =
    mode === 'group'
      ? GROUP_ORDER.flatMap((g) => {
          const delta = cents(num(ts.group_totals[g][index]) - num(ts.group_totals[g][index - 1]))
          // Liability deltas keep their stored sign: more debt is a NEGATIVE bar.
          return delta === 0
            ? []
            : [{ label: GROUP_LABELS[g], groupLabel: GROUP_LABELS[g], delta, color: GROUP_COLORS[g] }]
        })
      : (() => {
          const byId = new Map(ts.series.map((s) => [s.account_id, s.values]))
          // Components are already folded into their parents by the timeseries (spec §4.1);
          // drawing them too would count the same money twice.
          return ts.accounts.flatMap((a) => {
            if (a.is_component) return []
            const values = byId.get(a.id) ?? []
            const delta = cents(num(values[index]) - num(values[index - 1]))
            return delta === 0
              ? []
              : [{ label: a.name, groupLabel: GROUP_LABELS[a.group], delta, color: GROUP_COLORS[a.group] }]
          })
        })()
  rows.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
  // Folding has to EARN its row: at exactly MAX + 1 movers it would trade a named account for
  // a "+$3" mystery and save no height at all, so the eleventh keeps its name.
  const drawn = mode === 'group' || rows.length <= MAX_ACCOUNT_MOVERS + 1 ? rows : foldTail(rows)
  // Judged against the largest SINGLE mover — rows is sorted, so that is rows[0]; the folded
  // tail is a sum, not a move anyone made.
  const readable = net !== 0 && Math.abs(net) >= SHARE_FLOOR * Math.abs(rows[0]?.delta ?? 0)
  return drawn.map((bar) => ({ ...bar, share: readable ? bar.delta / net : null }))
}

/** One 28px row each, floored so a lone mover is not a sliver and capped so a long Accounts
 *  list is not a page (spec §4.2). */
export function moversHeight(rows: number): number {
  return Math.min(420, Math.max(200, 60 + 28 * rows))
}
/** The thickest a mover's bar is drawn. 24px in the row the card is configured for; when the row has
 *  grown on a tall window (useRoomyHeight: the chart beside it sets the row's height and this card
 *  fills it), the bars thicken in proportion instead of thinning out across the taller plot, up to
 *  40px. `rowGrowth` is the pixels that chart gained over its configured 360; none, no change. A
 *  dense Accounts list is still limited by its own row pitch, as before. */
export function moversBarMax(rowGrowth: number): number {
  return Math.min(40, Math.round(24 * (1 + Math.max(0, rowGrowth) / 360)))
}
/** "+$1.2K" / "-$840" — on a contribution bar the sign is the whole point. */
const signedCompact = (value: number): string => (value > 0 ? `+${formatCurrencyCompact(value)}` : formatCurrencyCompact(value))
/** "83%" — ONE spelling of the share, for the tooltip and the table twin alike. */
const sharePct = (share: number | null): string | null => (share === null ? null : formatPct(share, { signed: false, decimals: 0 }))

/** "What moved — {month}": sorted contribution bars between two snapshots (spec §4.2).
 *  Null on the first month and on a month where nothing moved. */
export function netWorthMoversOption(ts: NetWorthTimeseries, index: number, mode: MoversMode, rowGrowth = 0): EChartsOption | null {
  const movers = netWorthMovers(ts, index, mode)
  if (movers.length === 0) return null
  return {
    grid: grid('movements'),
    tooltip: itemTooltip<{ dataIndex?: number }>({
      // Account names are user text — itemTooltip escapes every label and sub it renders.
      body: (p) => {
        const mover = movers[p.dataIndex ?? -1]
        if (mover === undefined) return null
        const pct = sharePct(mover.share)
        const sub = [pct === null ? null : `${pct} of the change`, mode === 'account' ? mover.groupLabel : null].filter((part): part is string => part !== null).join(' · ')
        return { value: mover.delta, label: mover.label, sub: sub === '' ? undefined : sub }
      },
    }),
    xAxis: { ...moneyAxis(), splitNumber: 4 },
    // Give names and signed amounts their own gutters. Labels on the ends of
    // negative bars would compete with long account names at narrow widths.
    yAxis: [
      { type: 'category', data: movers.map(m => m.label), inverse: true,
        axisLine: { show: true, onZero: true, lineStyle: { color: MUTED } },
        axisLabel: { width: 94, overflow: 'truncate', interval: 0, color: INK } },
      { type: 'category', position: 'right', inverse: true,
        data: movers.map((_, i) => String(i)),
        axisTick: { show: false }, axisLine: { show: false }, splitLine: { show: false },
        axisLabel: { interval: 0, align: 'right', margin: 70, color: INK,
          formatter: (_, i) => signedCompact(movers[i].delta) } },
    ],
    series: [
      { type: 'bar', name: 'Change', ...BAR_MARKS, barMaxWidth: moversBarMax(rowGrowth),
        data: movers.map(m => ({ value: m.delta, itemStyle: { color: m.color } })) },
    ],
  }
}

/** The bars as a table (spec §4.2). `Change` is the plain number the bar drew; the share
 *  carries its % sign because that column is a ratio, not money. */
export function netWorthMoversCsv(ts: NetWorthTimeseries, index: number, mode: MoversMode): ExportTable {
  return {
    headers: ['Mover', 'Group', 'Change', 'Share of change'],
    rows: netWorthMovers(ts, index, mode).map((m) => [m.label, m.groupLabel ?? '', m.delta.toFixed(2), sharePct(m.share) ?? '']),
  }
}

/** "+$100.00" — the lede's move, signed like the bars' own labels. */
const signedCurrency = (value: number): string => (value > 0 ? `+${formatCurrency(value)}` : formatCurrency(value))
export interface MoversLede {
  fromLabel: string; fromValue: string; toLabel: string; toValue: string
  delta: string // the difference of the two SERVER totals, signed
  pct: string | null // the server's own mom_pct — null when it sent none for this month
  tone: Tone
}

/** The card's header strip (spec §4.2): from → to, then the move. Null on the first month.
 *  Every figure is the server's — the two totals and the percent are printed verbatim and
 *  the delta is the difference of those totals, never a client-recomputed percentage. The two
 *  ends are named by the day their balances describe (2026-09-23 spec §T7): "Sep 1 → Oct 1", or
 *  "Sep 1 → Sep 22 (provisional)". */
export function netWorthMoversLede(ts: NetWorthTimeseries, index: number): MoversLede | null {
  if (index < 1 || index >= ts.months.length) return null
  const delta = cents(num(ts.net_worth[index]) - num(ts.net_worth[index - 1]))
  const pct = ts.mom_pct[index]
  const from = snapshotAt(ts, index - 1)
  const to = snapshotAt(ts, index)
  return {
    fromLabel: formatAsOf(from), fromValue: formatCurrency(ts.net_worth[index - 1]),
    toLabel: `${formatAsOf(to)}${to.provisional ? ' (provisional)' : ''}`, toValue: formatCurrency(ts.net_worth[index]),
    delta: signedCurrency(delta), pct: pct == null ? null : formatPct(pct), tone: toneOf(delta),
  }
}
