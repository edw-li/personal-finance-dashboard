import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ApiError } from '../../api/client'
import { fetchWithholding, putTaxInputsLogged } from '../../api/taxes'
import { useConfirm } from '../feedback/confirm'
import { useLatest } from '../reorder/useLatest'
import Disclosure from '../Disclosure'
import InfoHint from '../InfoHint'
import type {
  ReconciliationApply,
  TaxInputsOut,
  WithholdingOut,
  WithholdingSafeHarbor,
} from '../../types/api'
import { formatCurrency, formatCurrencyWhole, formatPct } from '../../utils/format'
import { dayLabel, rowKeyOf } from './reconciliation'
import type { TaxNavigate } from './taxSections'
import { balanceFace } from './withholdingTrack'
import ActionCard from './withholding/ActionCard'
import Notes from './withholding/Notes'
import ReconciliationTable from './withholding/ReconciliationTable'
import { CombinedAnswer, Facts, SplitAnswer } from './withholding/Verdict'
import { PROFILE_BY_DATE_NOTE, sentence } from './withholding/words'
// This component's own sheet, like its siblings: the app-wide vocabulary
// (.card/.eyebrow/.error-banner/.empty-note/.drill-hint/.badge) is panels.css, which the PAGE imports.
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
 * is re-derived: every figure is the server's. The client arithmetic is display-only: the
 * sign/abs on a balance that picks its words, colour and glyph (utils/format.ts's Number() rule),
 * the per-check split of the remedy, and the track's geometry (withholdingTrack.ts).
 *
 * Laid out as answer, why, what to do (2026-12-16 secondary tabs spec §1): the verdict with its
 * track and facts beside the one call to action, the reconciliation, the side findings, and the
 * methodology folded into one disclosure. The drawn parts are the siblings in ./withholding/.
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
  // The rows an Apply landed on, for the year it landed in: the reload usually brings such a row
  // back matching, and the reconciliation hides matching rows at rest — which would unmount the
  // door the Apply just handed focus to. They stay shown until the toggle is pressed (review I1),
  // and no longer than the year and the page's refreshKey they were kept under: a reload the page
  // asks for (an edit made elsewhere) is not the Apply's, and lets them go.
  const [kept, setKept] = useState<{ year: number; refresh: number; keys: string[] }>({ year, refresh: refreshKey, keys: [] })
  const keptNow = kept.year === year && kept.refresh === refreshKey ? kept.keys : undefined
  const confirm = useConfirm()
  const latest = useLatest({ year, onVestApplied, refreshKey })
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
  // verdict says nothing and the action card's "To price this year" explains why.
  const balance = balanceFace(withholding === null ? null : withholding.balance_projected).amount
  // The split, when the profile carries both paystub rates. Null is the ordinary state —
  // nobody has typed the two rates yet — and it is what the action card's nudge is for.
  const split = withholding === null ? null : withholding.jurisdictions

  // D4 remedy: a positive balance split evenly over the checks still to come. Rides the
  // same null rule as the verdict — no liability, no remedy — and says nothing once the
  // year's checks are spent (there is no paycheck left to put it on). Under a split the
  // remedies are the SERVER's own per-jurisdiction figures (the action card reads them): two
  // forms, two numbers, and this division is not one of them.
  const remainingChecks =
    withholding === null ? 0 : withholding.checks_total - withholding.checks_elapsed
  const perCheck =
    balance !== null && balance > 0 && remainingChecks > 0 ? balance / remainingChecks : null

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
        setKept((was) => ({
          year,
          refresh: latest.current.refreshKey,
          keys: was.year === year && was.refresh === latest.current.refreshKey ? [...was.keys, rowKey] : [rowKey],
        }))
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
  // badge would say simulated and the figures would read "—" rather than crash on a null.
  const partnerSimulated = withholding !== null && withholding.partner_source === 'simulated'
  const partnerLeg = withholding === null ? null : withholding.partner_salary
  // Each simulated leg's counted-check facts (2026-09-23 spec §W1–§W2). The start-date
  // sentences they carry are side findings of their own (Notes) — so they leave the folded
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
  // them. The facts, the remedies, the split nudge and the vest Apply stay in the open. The
  // partner's provenance and the profile-by-date rule joined them (2026-12-16 secondary tabs
  // spec §1.8): they explain a figure rather than ask for anything.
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
    // Where the simulated partner leg comes from, and what it sets aside (§W2). A straight
    // apostrophe, like the server's own start-date sentence it used to sit above.
    if (partnerSimulated && partnerLeg !== null) {
      methodNotes.push(
        <p className="drill-hint" key="simulated">
          {`Simulated from ${
            partnerGrid?.name != null ? `${partnerGrid.name}'s` : 'their'
          } paycheck profile — ${partnerLeg.checks_elapsed} of ${partnerLeg.checks_total} checks${
            partnerGrid?.starts_on != null ? ` since ${dayLabel(partnerGrid.starts_on, year)}` : ''
          } at their all-in withholding %. Their entered W-2 withholding rows are ignored while that profile exists.`}
        </p>,
      )
    }
    // The rule that makes a partial year honest (§W1) — once, whichever grid starts late.
    if (grids.some((grid) => grid.starts_on != null)) {
      methodNotes.push(
        <p className="drill-hint" key="profile-by-date">
          {PROFILE_BY_DATE_NOTE}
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
      if (inlineNotes.has(warning)) continue // a side finding of its own instead (§W4, spec §1.7)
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
          <div className="wio">
            {/* Answer | what to do: two columns while there is an action, one without. */}
            <div className="wio-answer">
              <div className="wio-verdict-block">
                {split === null ? (
                  <CombinedAnswer withholding={withholding} effectiveRate={effectiveRate} />
                ) : (
                  <SplitAnswer split={split} />
                )}
                <Facts withholding={withholding} partnerGrid={partnerGrid} />
              </div>
              <ActionCard withholding={withholding} perCheck={perCheck} remaining={remainingChecks} goTo={goTo} />
            </div>

            {reconciliation !== null && (
              <ReconciliationTable
                rec={reconciliation}
                year={year}
                applying={applying}
                applyError={applyError}
                onApply={
                  onVestApplied === undefined
                    ? undefined
                    : (row, anchor) => {
                        if (row.apply !== null) void writeVestIncome(row.apply, rowKeyOf(row), anchor)
                      }
                }
                goTo={goTo}
                kept={keptNow}
                onToggle={() => setKept({ year, refresh: refreshKey, keys: [] })}
              />
            )}

            <Notes withholding={withholding} primaryGrid={primaryGrid} partnerGrid={partnerGrid} goTo={goTo} />

            {/* One accordion on the page, and the right tool for it: explanation, not controls. */}
            <Disclosure
              className="withholding-method"
              summary={`How this is estimated (${methodNotes.length} ${methodNotes.length === 1 ? 'note' : 'notes'})`}
            >
              {methodNotes}
            </Disclosure>
          </div>
        </div>
      )}
    </section>
  )
}
