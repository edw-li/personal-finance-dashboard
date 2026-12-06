import { Fragment, useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { fetchWithholding, putTaxInputsLogged } from '../../api/taxes'
import BusyButton from '../feedback/BusyButton'
import { useConfirm } from '../feedback/confirm'
import { useLatest } from '../reorder/useLatest'
import Disclosure from '../Disclosure'
import InfoHint from '../InfoHint'
import StatTile from '../StatTile'
import type {
  Reconciliation,
  ReconciliationApply,
  ReconciliationRow,
  TaxInputsOut,
  WithholdingJurisdiction,
  WithholdingOut,
  WithholdingSafeHarbor,
} from '../../types/api'
import { formatCurrency, formatCurrencyWhole, formatPct } from '../../utils/format'
import {
  dayLabel,
  differenceText,
  effectText,
  flagDetail,
  leadLine,
  matchedFace,
  projectedDetail,
  projectsWord,
  typedDetail,
  typedText,
} from './reconciliation'
import type { TaxNavigate } from './taxSections'
import type { Tone } from '../../utils/tone'
// This component's own sheet, like its siblings: the app-wide vocabulary
// (.card/.eyebrow/.kpi-row/.error-banner/.empty-note/.drill-hint) is panels.css, which the
// PAGE imports — and StatTile brings it along regardless.
import { FeedBanner } from '../shell/Feed'
import './taxes.css'

/**
 * "Will I owe?" — the year's liability against an estimate of what will actually be withheld:
 * salary checks at the paycheck profile's all-in withholding %, plus this year's RSU vests at
 * the supplemental rates and their marginal FICA.
 *
 * The CURRENT year only. The endpoint answers 422 for any other year (a settled year may well
 * be stored and summarizable, and this card still cannot be drawn for it), so the page gates
 * the mount on the same rule rather than spending a request on the refusal.
 *
 * Own feed, own failure surface (SummaryPanel's posture). Nothing here is stored and nothing
 * is re-derived: every figure is the server's, and the one piece of client arithmetic is the
 * display-only sign/abs on `balance_projected` that picks the balance tile's words, colour and
 * glyph (utils/format.ts's Number() rule).
 */
// The statutory harbor is the LESSER of two legs; either can be missing (a first year
// has no prior return, a refused engine year has no liability — the server sends null
// only when BOTH are). The server judged `met` on effective_threshold; this sentence
// only narrates which leg that figure came from, so it can never contradict the badge.
// The 90% literal matches the server's SAFE_HARBOR_CURRENT_MULTIPLIER (the
// supplemental-rates sentence below sets the precedent for statutory literals in copy).
// `lead` is what the sentence is ABOUT: the combined figure is approximate by construction
// (it compares all-in totals), while a per-jurisdiction one is the statutory rule itself —
// so the two must not be introduced with the same words. `priorNoun` names the reference
// figure for the same reason: under a split, `prior_total_tax` is that JURISDICTION's tax
// on last year's return, and calling it "total tax" beside a figure a third the size of one
// reads as an arithmetic error.
function safeHarborSentence(
  harbor: WithholdingSafeHarbor,
  lead = 'Safe harbor (approx.)',
  priorNoun = 'total tax',
): string {
  const prior =
    harbor.prior_year === null || harbor.multiplier === null || harbor.threshold === null
      ? null
      : `${formatPct(harbor.multiplier, { signed: false, decimals: 0 })} of ` +
        `${harbor.prior_year}'s ${priorNoun}`
  const current =
    harbor.current_year_threshold === null ? null : "90% of this year's projected liability"
  const met = harbor.met
    ? 'covered by projected withholding'
    : 'NOT covered by projected withholding'
  const effective = formatCurrency(harbor.effective_threshold)
  if (prior !== null && current !== null) {
    // Ties mark the current-year leg — the two figures are equal, so the label is moot.
    const binding =
      harbor.effective_threshold === harbor.current_year_threshold
        ? 'current-year'
        : 'prior-year'
    return (
      `${lead}: the lesser of ${prior} (${formatCurrency(harbor.threshold)}) ` +
      `and ${current} (${formatCurrency(harbor.current_year_threshold)}) is ${effective} — ` +
      `the ${binding} leg binds; ${met}`
    )
  }
  // One leg missing: the survivor's own figure IS the effective threshold, so it is
  // named once. (Both missing never reaches here — the server sends null instead.)
  if (prior === null && current === null) {
    // The contract sends null instead of a both-legs-missing object — armor for a
    // violated contract: name the figure without a leg rather than interpolating the
    // word "null" into user-facing copy (final review, minor 1).
    return `${lead}: ${effective} — ${met}`
  }
  return `${lead}: ${prior ?? current} is ${effective} — ${met}`
}

/**
 * The words, tone and glyph a balance wears — the card's one piece of client arithmetic
 * (the display-only sign/abs on a server figure, utils/format.ts's Number() rule), read
 * once for the combined balance and once per jurisdiction so the tiles cannot disagree
 * about what "positive" means.
 *
 * NULL is its own state: the server sends null for the liability AND the balance when it
 * REFUSED to price the year, and Number(null) is 0 — which would render as a confident
 * "dead even" beside a $0.00 balance.
 */
function balanceFace(raw: string | null): {
  amount: number | null
  tone: Tone
  direction: 'up' | 'down' | undefined
  words: string
} {
  const amount = raw === null ? null : Number(raw)
  return {
    amount,
    // Owing is the BAD direction, so the tone is the inverse of the number's sign — while
    // the glyph follows the NUMBER (a balance that grew points up however unwelcome it is),
    // which is exactly the case StatTile's explicit `direction` exists for.
    tone: amount === null || amount === 0 ? 'neutral' : amount > 0 ? 'negative' : 'positive',
    direction: amount === null || amount === 0 ? undefined : amount > 0 ? 'up' : 'down',
    words:
      amount === null
        ? 'no liability to compare'
        : amount > 0
          ? 'to pay at filing'
          : amount < 0
            ? 'refund expected'
            : 'dead even',
  }
}

/** One jurisdiction's balance tile plus its remedy line — the same shape twice, and the
 *  `form` is the only thing that differs, because a federal shortfall and a California one
 *  are fixed on two different pieces of paper. */
function JurisdictionTile({
  label,
  leg,
  form,
  hint,
}: {
  label: string
  leg: WithholdingJurisdiction
  form: string
  hint: string
}) {
  const face = balanceFace(leg.balance)
  return (
    <StatTile
      label={label}
      value={formatCurrency(face.amount === null ? null : Math.abs(face.amount))}
      delta={face.words}
      tone={face.tone}
      direction={face.direction}
      hint={`${hint} Fix a shortfall on ${form}.`}
    />
  )
}

/**
 * Server warning fragments arrive lowercase and unpunctuated ("partner checks before their first
 * profile's effective date use that profile"); the card prints them as sentences. A formatter at
 * the render site — never a rewrite of the payload (2026-09-13 polish spec §14; audit C4).
 */
function sentence(fragment: string): string {
  const text = fragment.trim()
  if (text === '') return text
  const capitalised = text.charAt(0).toUpperCase() + text.slice(1)
  return /[.!?…]$/.test(capitalised) ? capitalised : `${capitalised}.`
}

// The W1 sentence for a partial year (2026-09-23 spec §W1), shown wherever one is on screen.
const PROFILE_BY_DATE_NOTE =
  'Each check is priced by the paycheck profile in force on its date. For a raise or a new job, add a profile with its start date.'

/** The rows of one person, in the server's order (which is already person by person). */
function byPerson(rows: ReconciliationRow[]): { name: string; rows: ReconciliationRow[] }[] {
  const groups: { name: string; rows: ReconciliationRow[] }[] = []
  for (const row of rows) {
    const name = row.person_name ?? 'You'
    const last = groups[groups.length - 1]
    if (last !== undefined && last.name === name) last.rows.push(row)
    else groups.push({ name, rows: [row] })
  }
  return groups
}

/**
 * "Your inputs vs your records" (2026-09-23 spec §W4): each typed input beside what Paycheck,
 * Comp and ESPP project for it, grouped by person, with the tax each difference moves. Every
 * figure is the server's (the reconciliation, §W3). The headline above stays the balance on
 * the typed inputs — this strip only says how far those inputs are from the app's own records,
 * and the one write it offers is the RSU row's existing Apply chip, when the figures differ.
 */
function ReconciliationStrip({
  rec,
  year,
  applying,
  applyError,
  onApply,
  goTo,
}: {
  rec: Reconciliation
  year: number
  applying: string | null
  applyError: { key: string; message: string } | null
  /** Present only when the page can complete an Apply (it remounts the inputs form). */
  onApply?: (row: ReconciliationRow, anchor: HTMLElement) => void
  goTo?: TaxNavigate
}) {
  const headingId = useId()
  const matched = rec.rows.length > 0 ? matchedFace(rec.balance_if_matched) : null
  const groups = byPerson(rec.rows)
  const named = groups.length > 1 || (groups[0]?.name ?? 'You') !== 'You'
  return (
    <section className="recon-strip" aria-labelledby={headingId}>
      <h3 className="eyebrow" id={headingId}>
        Your inputs vs your records
        <InfoHint text="Your typed tax inputs beside what your paycheck profiles, RSU grants and ESPP lots project for the same year, and the tax each difference moves. Nothing is written: the balance above stays the one on your typed inputs — fix a line in Inputs when your records are right." />
      </h3>
      {rec.rows.length > 0 && (
        <>
          <p className={`recon-lead${rec.flagged_count > 0 ? ' is-flagged' : ''}`}>{leadLine(rec)}</p>
          {matched !== null && (
            <p className={`recon-matched${matched.tone === 'neutral' ? '' : ` delta-${matched.tone}`}`}>
              {matched.text}
            </p>
          )}
          <div className="recon-scroll">
            <table className="data-table recon-table">
              <thead>
                <tr>
                  <th scope="col">Line</th>
                  <th scope="col">Your inputs</th>
                  <th scope="col">Your records</th>
                  <th scope="col" className="num">
                    Difference
                  </th>
                  <th scope="col" className="num">
                    Tax effect
                  </th>
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {groups.map((group) => (
                  <Fragment key={group.name}>
                    {named && (
                      <tr className="recon-person">
                        <th scope="row" colSpan={6}>
                          {group.name}
                        </th>
                      </tr>
                    )}
                    {group.rows.map((row) => {
                      const typedNote = typedDetail(row)
                      const projectedNote = projectedDetail(row, year)
                      // Why a flagged RSU row differs (review finding 3): judged at the month's
                      // reference close, while the figures are on today's quote.
                      const flagNote = flagDetail(row, year)
                      const whose = row.person_name ?? 'you'
                      return (
                        <tr
                          key={`${row.person_id ?? 'you'}:${row.key}`}
                          className={row.flagged ? 'is-flagged' : undefined}
                          aria-label={`${row.label} — ${whose}`}
                        >
                          <td className="recon-line">
                            {row.label}
                            {/* The warn register in words as well as colour. */}
                            {row.flagged && <span className="badge recon-flag">differs</span>}
                          </td>
                          <td>
                            <span className="recon-figure">{typedText(row)}</span>
                            {typedNote !== null && <span className="recon-detail">{typedNote}</span>}
                          </td>
                          <td>
                            <span className="recon-source">{projectsWord(row)} </span>
                            <span className="recon-figure">{formatCurrency(row.projected)}</span>
                            {projectedNote !== null && (
                              <span className="recon-detail">{projectedNote}</span>
                            )}
                            {flagNote !== null && <span className="recon-detail">{flagNote}</span>}
                          </td>
                          <td className="num">{differenceText(row.difference)}</td>
                          <td className="num">{effectText(row.tax_effect, flagNote !== null)}</td>
                          <td className="recon-actions">
                            {row.apply !== null && onApply !== undefined && (
                              <BusyButton
                                type="button"
                                className="button chip"
                                busy={applying === `${row.key}:${row.person_id}`}
                                inert={applying !== null}
                                aria-label="Apply vest income to W-2 inputs"
                                // The row's own label and person — the server's target,
                                // never a hard-coded input or "the primary".
                                title={`Set ${row.label} to ${formatCurrency(row.apply.value)} for ${whose}`}
                                onClick={event => onApply(row, event.currentTarget)}
                              >
                                Apply
                              </BusyButton>
                            )}
                            {goTo !== undefined && (
                              <button
                                type="button"
                                className="chip"
                                aria-label={`Open Inputs — ${row.label}, ${whose}`}
                                onClick={() => goTo('inputs', { key: row.typed_keys[0], personId: row.person_id })}
                              >
                                Open Inputs
                              </button>
                            )}
                            {applyError?.key === `${row.key}:${row.person_id}` && <span className="feedback-status is-error" role="alert">{applyError.message}</span>}
                          </td>
                        </tr>
                      )
                    })}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {/* Keyed by position: two notes can say the same sentence (two lots sold the same day
          without a price), and a text key would clash. The list is the server's, in order. */}
      {rec.notes.map((note, index) => (
        <p className="drill-hint recon-note" key={index}>
          {note}
        </p>
      ))}
    </section>
  )
}

export default function WithholdingPanel({
  year,
  inputsDirty = false,
  onVestApplied,
  goTo,
  refreshKey = 0,
  effectiveRate,
}: {
  year: number
  /** The inputs form below holds unsaved edits: Apply asks before the page remounts it. */
  inputsDirty?: boolean
  /** The page's reload door: adopts the PUT echo, remounts the inputs form on it and
   *  refreshes the totals. The RSU row's Apply renders ONLY when the page provides this — an
   *  Apply that could not complete that loop would leave a stale form under a fresh number. */
  onVestApplied?: (echo: TaxInputsOut, batchId?: string | null, message?: string) => void
  /** The page's view switch (2026-09-13 polish spec §14): the partner note's "Open Inputs" and
   *  the missing-tables "Open Tax tables" doors. Absent → the sentences alone. */
  goTo?: TaxNavigate
  /** Bumped by the page when the year's answer moved under this card — an inputs or tables
   *  save, a filing-status change or its Undo; each new value reloads the feed, keeping the
   *  figures on screen until the fresh ones land. The card stays mounted while the other
   *  views are open, so without this the strip would go on showing a line the user had just
   *  fixed in Inputs (2026-09-23 spec §W4). */
  refreshKey?: number
  /** The year's effective rate (the Summary's totals), for Projected tax's second line (2026-09-25
   *  polish spec §4.4); null when the engine refused the year. */
  effectiveRate?: string | null
}) {
  // null = the feed has not answered yet (never a zeroed payload — "not loaded" and "nothing
  // withheld" say very different things under this heading).
  const [withholding, setWithholding] = useState<WithholdingOut | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  // An OBJECT, not a counter: Retry re-asserts the SAME year, and only a fresh identity
  // re-runs the effect below (HoldingDetailPanel's `span`, TaxesPage's `selection`).
  const [reload, setReload] = useState({})
  // D4's write, single-flight and with a failure surface of its own: an inputs PUT that
  // failed says nothing about the estimate already on screen, so it never touches `error`.
  const [applying, setApplying] = useState<string | null>(null)
  const [applyError, setApplyError] = useState<{ key: string; message: string } | null>(null)
  const confirm = useConfirm()
  const latest = useLatest({ year, onVestApplied })
  const applyFlight = useRef(false)
  const alive = useRef(true)
  const panelRef = useRef<HTMLElement>(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  // Two loads in flight — a year change over an open request — must land in order: only the
  // newest may write the card or complain about it.
  const seqRef = useRef(0)

  // Promise callbacks only: no setState in the effect's synchronous body (react-hooks 7). The
  // mount fetch is covered by the initial busy value; Retry flips it itself.
  useEffect(() => {
    const seq = ++seqRef.current
    fetchWithholding(year)
      .then((data) => {
        if (seq !== seqRef.current) return
        setWithholding(data)
        setError(null)
      })
      .catch((err: unknown) => {
        if (seq !== seqRef.current) return
        // The previous payload is KEPT (CompPage's schedule banner): a reload that failed did
        // not make the figures on screen untrue, only older — and the banner below says so
        // whenever there is something behind it. A FIRST-load failure has nothing to be stale,
        // so it gets the bare sentence.
        setError(err instanceof ApiError ? err.message : 'Failed to load the withholding estimate')
      })
      .finally(() => {
        if (seq === seqRef.current) setBusy(false)
      })
  }, [year, reload, refreshKey])

  const retry = () => {
    setBusy(true)
    setError(null)
    setReload({})
  }

  // Client math on this card is display-only (utils/format.ts's Number() rule): the sign/abs
  // below, and D4's per-check split further down. The SIGN of the server's own balance picks
  // the words, the colour and the glyph, and the figure beside them is that same server
  // string formatted — never a number this file computed (global rule 9).
  //
  // NULL is its own state, and the reason this is not a bare Number(): the server sends null
  // for the liability AND the balance when it REFUSED to price the year (a married year with
  // no bracket table for its filing status), and Number(null) is 0 — which this card used to
  // render as a confident "dead even" beside a $0.00 balance. Nothing is known there, so the
  // tile says nothing and the missing-brackets call to action below explains why.
  const combined = balanceFace(withholding === null ? null : withholding.balance_projected)
  const balance = combined.amount
  // The split, when the profile carries both paystub rates. Null is the ordinary state —
  // nobody has typed the two rates yet — and it is what the nudge below the card is for.
  const split = withholding === null ? null : withholding.jurisdictions

  // D4 remedy: a positive balance split evenly over the checks still to come. Rides the
  // same null rule as the tile — no liability, no remedy — and says nothing once the
  // year's checks are spent (there is no paycheck left to put it on).
  const remainingChecks =
    withholding === null ? 0 : withholding.checks_total - withholding.checks_elapsed
  const perCheck =
    balance !== null && balance > 0 && remainingChecks > 0 ? balance / remainingChecks : null
  // Under a split the remedies are the SERVER's own per-jurisdiction figures (money math
  // lives on the server), and the combined division above is not one of them: two forms,
  // two numbers, and their sum is not what either form should carry.
  const remedy = (leg: WithholdingJurisdiction, form: string) =>
    leg.remedy_per_check === null || Number(leg.remedy_per_check) <= 0 ? null : (
      <p className="hint withholding-remedy" key={form}>
        {`Add ${formatCurrency(leg.remedy_per_check)} per remaining paycheck on ${form}.`}
      </p>
    )

  // The card's one write (2026-09-23 spec §W4): the reconciliation strip's RSU row, offered by
  // the server only while the typed figure differs from a complete projection — the row carries
  // its own figure. With no reconciliation (a refused year, an older payload) there is no Apply
  // at all: nothing has checked the vest figure against the stored input.
  const writeVestIncome = async (apply: ReconciliationApply, rowKey: string, anchor: HTMLElement) => {
    if (onVestApplied === undefined || applyFlight.current) return
    if (inputsDirty && !await confirm({
      anchor,
      title: 'Apply vest income and discard unsaved inputs?',
      body: 'Applying writes the W-2 vest input and reloads the Inputs view, discarding its unsaved edits.',
      confirmLabel: 'Apply vest income',
      tone: 'default',
    })) return
    if (!alive.current || latest.current.year !== year || applyFlight.current) return
    applyFlight.current = true
    setApplying(rowKey)
    setApplyError(null)
    // The server's own target, person-qualified (code-quality M2): the row names the key, the
    // column and the figure, so the browser assumes nothing about whose input it is.
    try {
      const { data, batchId } = await putTaxInputsLogged(year, {
      values: {},
      rows: [{ key: apply.key, person_id: apply.person_id, value: apply.value }],
      })
      onVestApplied(data, batchId, `Set RSU income to ${formatCurrencyWhole(apply.value)}`)
      if (alive.current && latest.current.year === year) {
        // The matched row will lose Apply when this read lands; its Inputs door stays.
        if (document.activeElement === anchor) anchor.closest('tr')?.querySelector<HTMLElement>('[aria-label^="Open Inputs"]')?.focus({ preventScroll: true })
        // This card's own liability just moved with the input it wrote.
        setReload({})
      }
    } catch (err: unknown) {
      if (alive.current && latest.current.year === year) setApplyError({ key: rowKey, message: err instanceof ApiError ? err.message : 'Failed to apply the vest income' })
    } finally {
      applyFlight.current = false
      if (alive.current) setApplying(null)
      // A successful Apply may remove its row's chip. Keep a stable neighbouring door focused.
      requestAnimationFrame(() => {
        if (!alive.current || latest.current.year !== year || document.activeElement !== document.body) return
        const target = anchor.isConnected ? anchor : panelRef.current?.querySelector<HTMLElement>('[aria-label^="Open Inputs"]')
        target?.focus({ preventScroll: true })
      })
    }
  }

  // Which partner story this card is telling. The SOURCE picks the words (it is the
  // server's own decision, and the only field that can say "a profile exists"); the LEG
  // supplies the figures. A 'simulated' source with no leg would be a server bug — the
  // heading would say simulated and the rows would fall back to the entered ones rather
  // than crash on a null.
  const partnerSimulated = withholding !== null && withholding.partner_source === 'simulated'
  const partnerLeg = withholding === null ? null : withholding.partner_salary
  // Each simulated leg's counted-check facts (2026-09-23 spec §W1–§W2). The start-date
  // sentences they carry are shown beside the figures they explain — so they leave the folded
  // notes below, matched by equality with the server's own warning strings.
  const grids = withholding?.grids ?? []
  const primaryGrid = grids.find((grid) => grid.role === 'primary') ?? null
  const partnerGrid = grids.find((grid) => grid.role === 'partner') ?? null
  const inlineNotes = new Set(
    grids.map((grid) => grid.early_checks_note).filter((note): note is string => note !== null),
  )
  const reconciliation = withholding?.reconciliation ?? null

  // The methodology, folded (2026-09-13 polish spec §11; audit A2): the safe-harbor sentences,
  // the reference-return note, the assumptions paragraph and the server's own asterisks EXPLAIN
  // the estimate rather than act on it, so they sit behind ONE disclosure whose summary counts
  // them. The status line, the remedies, the split nudge and the vest Apply stay in the open.
  const methodNotes: ReactNode[] = []
  if (withholding !== null) {
    // Nothing at all when NEITHER statutory leg exists: a missing prior year is the normal
    // first-year case and arrives with no warning of its own. The multiplier is the SERVER'S —
    // 110% only above the IRC 6654(d)(1)(C) prior-year AGI gate, 100% at or below it.
    if (split === null && withholding.safe_harbor !== null) {
      methodNotes.push(
        <p className="hint" key="harbor">
          {safeHarborSentence(withholding.safe_harbor)}
          <InfoHint text="Real safe harbor is per-jurisdiction; this compares all-in totals — approximate by construction. The statutory harbor is the LESSER of last year's 100/110% figure and 90% of this year's liability." />
        </p>,
      )
    }
    // The real thing, once the split makes it computable: two harbors against two liabilities,
    // which is how the statute is actually written. The combined sentence above is suppressed
    // rather than shown alongside them.
    if (split !== null && split.federal.safe_harbor !== null) {
      methodNotes.push(
        <p className="hint" key="harbor-federal">
          {safeHarborSentence(split.federal.safe_harbor, 'Federal safe harbor', 'federal tax')}
          <InfoHint text="IRC 6654: the LESSER of 100/110% of last year's federal tax and 90% of this year's. Withhold at least that much and the underpayment penalty does not apply, however large the April bill is." />
        </p>,
      )
    }
    if (split !== null && split.state.safe_harbor !== null) {
      methodNotes.push(
        <p className="hint" key="harbor-state">
          {safeHarborSentence(split.state.safe_harbor, 'California safe harbor', 'California tax')}
          <InfoHint text="R&TC 19136, the federal rule with one extra clause: at $1,000,000 of California AGI the prior-year leg is gone and only 90% of this year's tax will do." />
        </p>,
      )
    }
    // The wedding-year note: the reference return is last year's, so on the first married year it
    // was filed under another status. A labelling matter, never a math one; skipped when the prior
    // leg is missing — there is no reference return to label.
    if (
      withholding.safe_harbor !== null &&
      withholding.safe_harbor.prior_filing_status !== null &&
      withholding.safe_harbor.prior_filing_status !== withholding.filing_status
    ) {
      methodNotes.push(
        <p className="hint" key="reference">
          {`That reference return was filed as ${withholding.safe_harbor.prior_filing_status.replaceAll(
            '_',
            ' ',
          )} — still the legal safe harbor, just a different household.`}
        </p>,
      )
    }
    // What the estimate ASSUMED, in the order it bites: the check grid, the FICA stacking, and
    // the quote the future half rides. "Tends to err toward owing more" rather than a flat
    // promise: the stacking leans that way, but additional-Medicare convexity can run the other,
    // and an even grid is direction-neutral.
    methodNotes.push(
      <p className="drill-hint" key="assumptions">
        Semi-monthly checks are priced on the real paydays (the 15th and the last day of the
        month, moved back to a business day); other pay cadences use an even calendar grid.
        Vest FICA stacks on top of salary rather than by date — an approximation that tends to
        err toward owing more. Future vests are valued at the latest quote. Supplemental rates:
        22% federal, rising to 37% above $1,000,000 of vests and bonuses in a year; California
        10.23% on vests and 6.6% on bonuses.
      </p>,
    )
    // Advisory, never an error banner: the estimate CAME BACK — these are the honest asterisks
    // on what it was computed from, each naming a piece that was left out. Text-as-key: a fixed
    // list of distinct sentences rendered straight from the payload.
    for (const warning of withholding.warnings) {
      if (inlineNotes.has(warning)) continue // shown beside its figure instead (§W4)
      methodNotes.push(
        <p className="hint" key={warning}>
          {sentence(warning)}
        </p>,
      )
    }
  }

  return (
    <section className="card withholding-panel" ref={panelRef}>
      <h2 className="eyebrow">
        Will I owe? — {year}
        <InfoHint text="Estimated all-in withholding — salary checks plus RSU vests — against the tax engine&apos;s liability for this year. An estimate, not advice." />
      </h2>
      {/* Guarded rather than handed a bare expression: the stale cue only when there IS
          something stale (CompPage's rule), and the composed sentence would read "null — …"
          for a null error. */}
      {error !== null && (
        <FeedBanner
          error={withholding === null ? error : `${error} — may be showing earlier figures.`}
          retry={retry}
          // Named, because the PAGE has a Retry of its own (the year-list banner) and two
          // buttons called "Retry" are two doors a screen reader cannot tell apart.
          retryLabel="Retry loading the withholding estimate"
        />
      )}
      {withholding === null ? (
        // A first load that FAILED leaves the banner above as the whole card: "Loading…"
        // under an error would read as a request that is still coming.
        error === null && <p className="empty-note">Loading…</p>
      ) : (
        // Dimmed while a reload is in flight over figures that are still on screen — the same
        // treatment the page gives its own panels.
        <div className={`loading-dim${busy ? ' is-loading' : ''}`}>
          {/* With the split there is no "one balance" to lead with: a federal refund and a
              California shortfall are two facts, and the combined figure below them is the
              summary, not the headline. Without it, the three tiles the card has always had. */}
          {split === null ? (
            <div className="kpi-row">
              <StatTile
                label="Projected tax"
                value={formatCurrency(withholding.liability_total)}
                // Its second line (2026-09-25 polish spec §4.4): the year's effective rate, the page's
                // own figure; nothing to say when the engine refused the year.
                delta={
                  effectiveRate === undefined
                    ? undefined
                    : effectiveRate === null || withholding.liability_total === null
                      ? 'not computed'
                      : `${formatPct(effectiveRate, { signed: false })} effective`
                }
                tone="neutral"
                hint="The tax engine’s total on your typed inputs — enter full-year figures, including paychecks and vests still to come."
              />
              <StatTile
                label="Projected withholding"
                value={formatCurrency(withholding.total.projected)}
                delta={`${formatCurrencyWhole(withholding.total.ytd)} so far`}
                // A level with its own progress under it, not a movement: no glyph, no colour.
                tone="neutral"
                hint="Salary checks at your all-in withholding %, RSU vests at 22% federal + 10.23% CA and W-2 bonuses at 22% + 6.6%, plus the FICA on both."
              />
              <StatTile
                label="Projected balance"
                value={formatCurrency(balance === null ? null : Math.abs(balance))}
                delta={combined.words}
                tone={combined.tone}
                direction={combined.direction}
                hint="Liability minus projected withholding — positive means withholding falls short."
              />
            </div>
          ) : (
            <div className="kpi-row">
              <JurisdictionTile
                label="Federal balance"
                leg={split.federal}
                form="W-4 line 4c"
                hint="Federal income tax — including capital gains and the NIIT — minus what will be withheld for it."
              />
              <JurisdictionTile
                label="California balance"
                leg={split.state}
                form="DE 4"
                hint="California income tax minus what will be withheld for it."
              />
              {/* Informational, and shaped differently on purpose: payroll tax is withheld
                  by an employer at statutory rates, so there is no balance to act on and no
                  form to act on it with — only whether the two figures look like each other. */}
              <StatTile
                label="Payroll taxes"
                value={formatCurrency(split.payroll.withheld_projected)}
                delta={`${formatCurrencyWhole(split.payroll.liability)} owed`}
                tone="neutral"
                hint="Medicare, Social Security and CA SDI, withheld by payroll at statutory rates — informational: there is no form to change."
              />
            </div>
          )}

          <p className="drill-hint">
            {`${formatCurrency(withholding.total.ytd)} withheld so far · ${
              withholding.checks_elapsed
            } of ${withholding.checks_total} checks · vest income so far ${formatCurrency(
              withholding.vest.income_ytd,
            )}`}
          </p>
          {/* The primary's own §W1 sentence, beside the check count it qualifies — and the
              rule that makes a partial year honest, wherever one shows (§W1). */}
          {primaryGrid?.early_checks_note != null && (
            <>
              <p className="hint withholding-start">{sentence(primaryGrid.early_checks_note)}</p>
              {primaryGrid.starts_on != null && (
                <p className="drill-hint">{PROFILE_BY_DATE_NOTE}</p>
              )}
            </>
          )}

          {reconciliation !== null && (
            <ReconciliationStrip
              rec={reconciliation}
              year={year}
              applying={applying}
              applyError={applyError}
              onApply={
                onVestApplied === undefined
                  ? undefined
                  : (row, anchor) => {
                      if (row.apply !== null) void writeVestIncome(row.apply, `${row.key}:${row.person_id}`, anchor)
                    }
              }
              goTo={goTo}
            />
          )}

          {/* The combined figures keep a line of their own under a split: they are what the
              calendar prices its estimated payments with, and what the year as a whole
              comes to. */}
          {split !== null && (
            <p className="drill-hint">
              {`Combined: ${formatCurrency(withholding.liability_total)} tax · ${formatCurrency(
                withholding.total.projected,
              )} projected withholding · ${formatCurrency(
                balance === null ? null : Math.abs(balance),
              )} ${combined.words}`}
            </p>
          )}

          {/* The one actionable line on the card: the shortfall as a per-check number, which
              is the shape W-4 line 4(c) actually takes. Under a split there are two of them,
              each aimed at the form that jurisdiction is actually fixed on. */}
          {split === null
            ? perCheck !== null && (
                <p className="hint withholding-remedy">
                  {`Add ${formatCurrency(perCheck)} per remaining paycheck (W-4 line 4c) to close the gap.`}
                </p>
              )
            : [remedy(split.federal, 'W-4 line 4c'), remedy(split.state, 'DE 4')]}

          {/* The nudge that turns one balance into three. Only when the split is missing —
              it is a call to action, and there is nothing to act on once it is done. */}
          {split === null && (
            <p className="hint">
              Enter the federal and state rates from a paystub on your{' '}
              <Link to="/paycheck">paycheck profile</Link> to split this balance by
              jurisdiction.
            </p>
          )}

          {/* The partner mini-section: read-only on purpose. The inputs form BELOW this card
              already edits all three rows (they are seeded per-person definitions, so it
              renders an editable cell for each in the partner column), and a second editor
              here would be two write paths racing over one row. Simulated mode swaps the two
              tracker rows for the leg the server computed — the rows stay editable below,
              they simply stop being this card's answer. */}
          {withholding.partner_wages !== null && (
            <div className="withholding-partner">
              <h3 className="eyebrow">
                {partnerSimulated ? 'Partner — simulated' : 'Partner — entered, not simulated'}
              </h3>
              <dl className="withholding-partner-facts">
                <div>
                  <dt>W-2 wages</dt>
                  {/* Both modes: wages are the year's W-2 inputs, never the simulation —
                      the liability beside them is computed on exactly these. */}
                  <dd>{formatCurrency(withholding.partner_wages)}</dd>
                </div>
                {partnerSimulated ? (
                  <>
                    <div>
                      <dt>Withheld so far</dt>
                      <dd>{formatCurrency(partnerLeg === null ? null : partnerLeg.ytd)}</dd>
                    </div>
                    <div>
                      {/* NOT "Projected withholding": that is the label of this card's own
                          stat tile, which carries the HOUSEHOLD total. Two rows spelled the
                          same with different money on one card is the ambiguity this whole
                          batch exists to remove. */}
                      <dt>Projected for the year</dt>
                      <dd>{formatCurrency(partnerLeg === null ? null : partnerLeg.projected)}</dd>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <dt>Federal withheld</dt>
                      <dd>
                        {withholding.partner_withheld_fed === null
                          ? 'not entered'
                          : formatCurrency(withholding.partner_withheld_fed)}
                      </dd>
                    </div>
                    <div>
                      <dt>State withheld</dt>
                      <dd>
                        {withholding.partner_withheld_state === null
                          ? 'not entered'
                          : formatCurrency(withholding.partner_withheld_state)}
                      </dd>
                    </div>
                  </>
                )}
              </dl>
              {partnerSimulated ? (
                partnerLeg !== null && (
                  <>
                    <p className="drill-hint">
                      {`Simulated from ${
                        // A straight apostrophe, like the server's own sentence beneath it
                        // ("Grace's checks on or before …") — they read as one passage.
                        partnerGrid?.name != null ? `${partnerGrid.name}'s` : 'their'
                      } paycheck profile — ${partnerLeg.checks_elapsed} of ${partnerLeg.checks_total} checks${
                        partnerGrid?.starts_on != null ? ` since ${dayLabel(partnerGrid.starts_on, year)}` : ''
                      } at their all-in withholding %. Their entered W-2 withholding rows are ignored while that profile exists.`}
                    </p>
                    {/* A partial year (§W1): the rule, and the sentence naming the start. */}
                    {partnerGrid?.starts_on != null && (
                      <p className="drill-hint">{PROFILE_BY_DATE_NOTE}</p>
                    )}
                    {partnerGrid?.early_checks_note != null && (
                      <p className="hint withholding-start">
                        {sentence(partnerGrid.early_checks_note)}
                      </p>
                    )}
                  </>
                )
              ) : (
                <p className="drill-hint">
                  Your side is simulated from paycheck profiles; your partner&rsquo;s is
                  entered. Edit all three in Inputs. Partner amounts are already counted once in
                  each total above — don&rsquo;t add them again.
                  {goTo !== undefined && (
                    <>
                      {' '}
                      <button type="button" className="button" onClick={() => goTo('inputs', { key: 'w2_fed_withholding', person: 'partner' })}>
                        Open Inputs
                      </button>
                    </>
                  )}
                </p>
              )}
            </div>
          )}

          {/* One sentence, and only when it is real money: the trap is a THRESHOLD mismatch,
              so a negative gap (over-withholding) is left in the payload and out of the copy. */}
          {Number(withholding.additional_medicare_gap) > 0 && (
            <p className="hint withholding-trap">
              {`Additional Medicare gap ≈${formatCurrency(
                withholding.additional_medicare_gap,
              )}: each employer withholds the 0.9% surtax only above $200,000 of its own wages, but this return owes it on its combined wages above a lower threshold — wages that stay under the per-employer line still leave this much unwithheld.`}
              <InfoHint text="Form 8959. Close it with a W-4 line 4(c) extra-withholding amount or a quarterly estimated payment." />
            </p>
          )}

          {/* Not "those lines compute as 0": the engine REFUSES a married year whose tables
              are missing rather than walking a single filer's thresholds, which is why the
              two tiles above read "—". This is the call to action that owns that state. */}
          {withholding.brackets_missing_for_status.length > 0 && (
            <p className="hint withholding-cta">
              {`No ${withholding.brackets_missing_for_status.join(
                ', ',
              )} bracket table for this year’s filing status — the tax engine cannot price the year until they exist. Add them in Tax tables, or clone another year’s and edit the thresholds.`}
              {goTo !== undefined && (
                <>
                  {' '}
                  <button type="button" className="button" onClick={() => goTo('tables')}>
                    Open Tax tables
                  </button>
                </>
              )}
            </p>
          )}

          {/* The two halves of the app that both know about vest income have to agree: this
              card counts the vests, while the engine's total above it knows only what the
              inputs form was told — which is where the reader has to go to fix it. Only without
              a reconciliation (a refused year, an older payload), and a sentence only: the one
              Apply is the RSU row's, offered while the figures differ (§W4). */}
          {reconciliation === null && Number(withholding.vest.income_projected) > 0 && (
            <p className="hint">
              {`This year's vests imply ≈${formatCurrency(
                withholding.vest.income_projected,
              )} of W-2 income at vest prices — make sure your W-2 inputs in the Inputs view include it.`}
            </p>
          )}

          {/* The write's OWN failure line: the estimate above it came back and is still
              true, so this never becomes the card's error banner. */}

          {/* One accordion on the page, and the right tool for it: explanation, not controls. */}
          <Disclosure
            className="withholding-method"
            summary={`How this is estimated (${methodNotes.length} ${methodNotes.length === 1 ? 'note' : 'notes'})`}
          >
            {methodNotes}
          </Disclosure>
        </div>
      )}
    </section>
  )
}
