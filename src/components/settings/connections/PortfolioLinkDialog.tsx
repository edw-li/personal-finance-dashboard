import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ApiError, describeError, errorDetail } from '../../../api/client'
import {
  previewPortfolioLink,
  putPortfolioLink,
  type AwardCost,
  type ConnectionAccountOut,
  type PortfolioKeepIn,
  type PortfolioLinkIn,
  type PortfolioLinkPreviewOut,
  type PortfolioPositionIn,
  type PreviewRowOut,
} from '../../../api/connections'
import type { SecurityOut } from '../../../types/api'
import { formatCurrency, formatDate, formatShares } from '../../../utils/format'
import Dialog from '../../dialog/Dialog'
import BusyButton from '../../feedback/BusyButton'
import { FeedBanner } from '../../shell/Feed'
import {
  accountName,
  awardRestWords,
  carriedWords,
  leftOutWords,
  linkSubtitle,
  linkTitle,
  linkedAccountsNote,
  moneyChange,
  optionLabel,
  perShare,
  saveLabel,
  tileWords,
  whatHappens,
} from './portfolioWords'
import { failureWords } from './words'

/** What the reader has chosen. A label is '' until a new one is named. */
interface Choices {
  account: string
  /** The account select is on "New Portfolio account…". */
  newAccount: boolean
  /** ESPP shares and award shares in two accounts (spec §5.4). */
  two: boolean
  rest: string
  newRest: boolean
  awardCost: AwardCost
  /** Per holding, by the preview row's key (`{part}:{symbol}`): only what the reader chose. */
  positions: Record<string, PortfolioPositionIn>
  /** Null is the server's default; set once the reader ticks a box. */
  keep: PortfolioKeepIn[] | null
}

/** What the server answered for one body: the body's text is the key, so a save sends exactly it. */
type Answer =
  | { key: string; attempt: number; kind: 'ok'; preview: PortfolioLinkPreviewOut }
  | { key: string; attempt: number; kind: 'refused' | 'failed'; message: string }

/** The typed text not yet sent: a new label, or a carried cost, is sent when the box is left. */
interface Drafts {
  account?: string
  rest?: string
  costs: Record<string, string>
}

const NO_DRAFTS: Drafts = { costs: {} }
const CHOOSE = 'choose'

/** The body the choices make, or null while a label is still to be named. */
function bodyOf(choices: Choices): PortfolioLinkIn | null {
  if (choices.account === '' || (choices.two && choices.rest === '')) return null
  return {
    account: choices.account,
    rest_account: choices.two ? choices.rest : null,
    award_cost: choices.awardCost,
    positions: Object.values(choices.positions),
    keep: choices.keep,
  }
}

const sameKept = (row: PreviewRowOut) => (kept: PortfolioKeepIn) =>
  kept.account === row.account && kept.security_id === row.security_id

/**
 * Keep a Portfolio account up to date from a brokerage account (portfolio positions spec §7, §9.2). The
 * dialog asks the server what linking would change today each time a choice changes — a typed label or
 * cost once its box is left, not per keystroke — and shows only the newest answer. Every figure in it
 * is the server's. Save sends the very body that answer was for, so what is saved is what was shown; a
 * choice still being previewed keeps Save quiet. A refused choice is said inline and the dialog stays.
 */
export default function PortfolioLinkDialog({
  open,
  external,
  institution,
  labels,
  keptBy,
  securities,
  account,
  onRead,
  onClose,
  onSaved,
}: {
  open: boolean
  external: ConnectionAccountOut
  /** The login's institution, until a preview names it. */
  institution: string
  /** The Portfolio account labels, in the roster's order. */
  labels: readonly string[]
  /** Each label another brokerage account keeps, to that account's name. */
  keptBy: ReadonlyMap<string, string>
  securities: readonly SecurityOut[]
  /** The Portfolio account chosen in the cell; null for a new one. */
  account: string | null
  /** Reads every login now (the page's Read balances now); resolves once the read is done. */
  onRead: () => Promise<void>
  onClose: () => void
  onSaved: (saved: ConnectionAccountOut) => void
}) {
  const seed = (): Choices => {
    const link = external.portfolio
    // A linked account opens on its own link whatever was chosen in the cell: a link is not moved in
    // place, and the accounts section says how to keep another account instead.
    if (link !== null) {
      return {
        account: link.account, newAccount: false, two: link.rest_account !== null, rest: link.rest_account ?? '',
        newRest: false, awardCost: link.award_cost, positions: {}, keep: null,
      }
    }
    return {
      account: account ?? '', newAccount: account === null, two: false, rest: '', newRest: false,
      awardCost: 'close', positions: {}, keep: null,
    }
  }
  const keyOf = (choices: Choices) => {
    const body = bodyOf(choices)
    return body === null ? null : JSON.stringify(body)
  }

  const [choices, setChoices] = useState(seed)
  // The body as the dialog opened on it: anything else is a choice a close would throw away.
  const [openedKey, setOpenedKey] = useState(() => keyOf(choices))
  const [drafts, setDrafts] = useState<Drafts>(NO_DRAFTS)
  const [answer, setAnswer] = useState<Answer | null>(null)
  // The newest preview that was ready to show: kept on screen while a newer choice is asked about.
  const [shown, setShown] = useState<PortfolioLinkPreviewOut | null>(null)
  // Bumped by Retry and after Read balances now: the same body is asked about again.
  const [attempt, setAttempt] = useState(0)
  const [showSame, setShowSame] = useState(false)
  const [reading, setReading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const asked = useRef(0)
  const ids = useId()

  // Each open starts from what is stored and the choice made in the cell, never an earlier visit's.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      const seeded = seed()
      setChoices(seeded)
      setOpenedKey(keyOf(seeded))
      setDrafts(NO_DRAFTS)
      setAnswer(null)
      setShown(null)
      setShowSame(false)
      setSaveError(null)
    }
  }

  const bodyKey = keyOf(choices)
  // The stored link, when the account has one: its Portfolio accounts are then fixed (spec §7.3).
  const linked = external.portfolio

  useEffect(() => {
    if (!open || bodyKey === null) return
    // Only the newest question's answer is kept: an earlier one that lands late is dropped.
    const mine = ++asked.current
    previewPortfolioLink(external.id, JSON.parse(bodyKey) as PortfolioLinkIn)
      .then((preview) => {
        if (mine !== asked.current) return
        setAnswer({ key: bodyKey, attempt, kind: 'ok', preview })
        setShown(preview)
      })
      .catch((err: unknown) => {
        if (mine !== asked.current) return
        const refused = err instanceof ApiError && err.status === 422
        setAnswer({
          key: bodyKey,
          attempt,
          kind: refused ? 'refused' : 'failed',
          message: refused ? errorDetail(err) : describeError(err, 'what would change'),
        })
      })
    return () => {
      asked.current += 1
    }
  }, [open, bodyKey, attempt, external.id])

  // The answer for the choices as they stand, or null while it is on its way.
  const current = answer !== null && answer.key === bodyKey && answer.attempt === attempt ? answer : null
  const view = current?.kind === 'ok' ? current.preview : shown
  const ready = current?.kind === 'ok' && current.preview.ready
  const quiet = !ready || saving || reading
  const by = view?.institution ?? institution
  const hasDrafts = drafts.account !== undefined || drafts.rest !== undefined || Object.keys(drafts.costs).length > 0
  const unsaved = bodyKey !== openedKey || hasDrafts
  // The preview says when the employer's shares can be divided by the ESPP lots (it reports no cost for
  // them, or the link is already an awards link). The reading's own count of the employer's stock does
  // not: every brokerage account has one, even at none.
  const awardsPossible = view?.awards != null || choices.two

  const update = (patch: Partial<Choices>) => {
    setChoices((now) => ({ ...now, ...patch }))
    setSaveError(null)
  }

  const choosePosition = (row: PreviewRowOut, patch: Partial<PortfolioPositionIn>) => {
    setChoices((now) => ({
      ...now,
      positions: {
        ...now.positions,
        [row.key]: { ...(now.positions[row.key] ?? { part: row.part, symbol: row.symbol }), ...patch },
      },
    }))
    setSaveError(null)
  }

  /** How the award shares are costed. No cost has no carried figure to set, so a cost typed for the award
   *  shares (sent or still in its box) goes with that choice: the server refuses one, and the box to take
   *  it back is not shown. */
  const chooseAwardCost = (awardCost: Choices['awardCost']) => {
    if (awardCost === 'none') {
      setChoices((now) => {
        const positions: Choices['positions'] = {}
        for (const [key, position] of Object.entries(now.positions)) {
          if (position.part !== 'rest') {
            positions[key] = position
            continue
          }
          const rest = { ...position }
          delete rest.cost
          // Nothing but its two keys left: it chooses nothing.
          if (Object.keys(rest).length > 2) positions[key] = rest
        }
        return { ...now, awardCost, positions }
      })
      setDrafts((now) => ({
        ...now,
        costs: Object.fromEntries(Object.entries(now.costs).filter(([key]) => !key.startsWith('rest:'))),
      }))
      setSaveError(null)
      return
    }
    update({ awardCost })
  }

  const kept = (row: PreviewRowOut) => (choices.keep === null ? row.kept : choices.keep.some(sameKept(row)))

  const keepRow = (row: PreviewRowOut, keep: boolean) => {
    if (row.security_id === null || view === null) return
    const base =
      choices.keep ??
      view.rows
        .filter((other) => other.status === 'removed' && other.kept && other.security_id !== null)
        .map((other) => ({ account: other.account, security_id: other.security_id as number }))
    const others = base.filter((entry) => !sameKept(row)(entry))
    update({ keep: keep ? [...others, { account: row.account, security_id: row.security_id }] : others })
  }

  /** A typed label is sent once its box is left. */
  const commitLabel = (which: 'account' | 'rest') => {
    const draft = drafts[which]
    if (draft === undefined) return
    setDrafts((now) => ({ ...now, [which]: undefined }))
    update(which === 'account' ? { account: draft.trim() } : { rest: draft.trim() })
  }

  const ownCost = (row: PreviewRowOut) => choices.positions[row.key]?.cost ?? row.after?.cost ?? ''

  /** A typed cost is sent once its box is left, and only when it says something new. */
  const commitCost = (row: PreviewRowOut) => {
    const draft = drafts.costs[row.key]
    if (draft === undefined) return
    setDrafts((now) => {
      const costs = { ...now.costs }
      delete costs[row.key]
      return { ...now, costs }
    })
    const typed = draft.trim()
    if (typed === '' || typed === ownCost(row)) return
    choosePosition(row, { cost: typed })
  }

  const read = () => {
    if (reading) return
    setReading(true)
    void onRead().finally(() => {
      setReading(false)
      setAttempt((count) => count + 1)
    })
  }

  const save = () => {
    if (quiet || current === null) return
    setSaving(true)
    setSaveError(null)
    putPortfolioLink(external.id, JSON.parse(current.key) as PortfolioLinkIn)
      .then((saved) => {
        onSaved(saved)
        onClose()
      })
      .catch((err: unknown) => setSaveError(failureWords(err)))
      .finally(() => setSaving(false))
  }

  /** The select of Portfolio accounts, with its box for a new label. */
  const accountField = (which: 'account' | 'rest', label: string, newLabel: string) => {
    const isNew = which === 'account' ? choices.newAccount : choices.newRest
    const chosen = which === 'account' ? choices.account : choices.rest
    const offered = chosen === '' || isNew || labels.includes(chosen) ? labels : [chosen, ...labels]
    const value = isNew ? 'new' : chosen === '' ? '' : `account:${chosen}`
    return (
      <>
        <label className="form-field">
          {label}
          <select
            className="field-input"
            aria-label={label}
            value={value}
            onChange={(event) => {
              const picked = event.target.value
              if (picked === '') return
              setDrafts((now) => ({ ...now, [which]: undefined }))
              const name = picked === 'new' ? '' : picked.slice('account:'.length)
              update(which === 'account' ? { account: name, newAccount: picked === 'new' } : { rest: name, newRest: picked === 'new' })
            }}
          >
            {value === '' && <option value="">Choose an account</option>}
            {offered.map((offer) => (
              <option key={offer} value={`account:${offer}`} disabled={keptBy.has(offer)}>
                {optionLabel(offer, keptBy.get(offer))}
              </option>
            ))}
            <option value="new">New Portfolio account…</option>
          </select>
        </label>
        {isNew && (
          <label className="form-field">
            {newLabel}
            <input
              type="text"
              className="field-input"
              aria-label={newLabel}
              maxLength={120}
              value={drafts[which] ?? chosen}
              onChange={(event) => {
                const typed = event.target.value
                setDrafts((now) => ({ ...now, [which]: typed }))
              }}
              onBlur={() => commitLabel(which)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                commitLabel(which)
              }}
            />
          </label>
        )}
      </>
    )
  }

  /** A carried cost's box, with how it is made up under it. */
  const costField = (row: PreviewRowOut) => {
    const made = carriedWords(row.carried)
    const label = `Cost basis of ${row.symbol}`
    return (
      <span className="connections-link-cost">
        <input
          type="text"
          inputMode="decimal"
          className="field-input"
          aria-label={label}
          value={drafts.costs[row.key] ?? ownCost(row)}
          onChange={(event) => {
            const typed = event.target.value
            setDrafts((now) => ({ ...now, costs: { ...now.costs, [row.key]: typed } }))
          }}
          onBlur={() => commitCost(row)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            commitCost(row)
          }}
        />
        {made !== null && <span className="settings-note">{made}</span>}
      </span>
    )
  }

  const holdingCell = (row: PreviewRowOut) => (
    <span className="connections-link-holding">
      <strong>{row.ticker ?? row.symbol}</strong>
      {row.name !== null && <span className="settings-note">{row.name}</span>}
      {choices.two && <span className="settings-note">{row.account}</span>}
    </span>
  )

  const changesSection = (preview: PortfolioLinkPreviewOut): ReactNode => {
    const changing = preview.rows.filter((row) => row.status !== 'same' && row.status !== 'removed')
    const removed = preview.rows.filter((row) => row.status === 'removed')
    const same = preview.rows.filter((row) => row.status === 'same')
    const listed = [...changing, ...removed, ...(showSame ? same : [])]
    return (
      <>
        {listed.length > 0 && (
          <div className="settings-scroll connections-link-changes" role="region" aria-label="Changes" tabIndex={0}>
            <table className="data-table connections-link-table" aria-label="Holdings that change">
              <thead>
                <tr>
                  <th scope="col">Holding</th>
                  <th scope="col" className="num">Shares now</th>
                  <th scope="col" className="num">{by}</th>
                  <th scope="col" className="num">Avg cost now</th>
                  <th scope="col" className="num">{by}</th>
                  <th scope="col">What happens</th>
                </tr>
              </thead>
              <tbody>
                {listed.map((row) => (
                  <tr key={row.key} data-status={row.status}>
                    <td>{holdingCell(row)}</td>
                    <td className="num">{formatShares(row.before?.shares ?? null)}</td>
                    <td className="num">{formatShares(row.after?.shares ?? null)}</td>
                    <td className="num">{perShare(row.before?.avg_cost ?? null)}</td>
                    <td className="num">{perShare(row.after?.avg_cost ?? null)}</td>
                    <td>
                      <span className="connections-link-what">{whatHappens({ ...row, kept: kept(row) }, by)}</span>
                      {row.status === 'removed' && row.security_id !== null && (
                        <label className="connections-link-keep">
                          <input
                            type="checkbox"
                            aria-label={`Keep ${row.ticker ?? row.symbol} as a typed row`}
                            checked={kept(row)}
                            onChange={(event) => keepRow(row, event.target.checked)}
                          />
                          Keep as a typed row
                        </label>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {same.length > 0 && (
          <p className="settings-note connections-link-same">
            <span>
              {same.length === 1
                ? '1 holding already agrees and stays as it is.'
                : `${same.length} holdings already agree and stay as they are.`}
            </span>{' '}
            <button type="button" className="button connections-link-show" aria-expanded={showSame} onClick={() => setShowSame((now) => !now)}>
              {showSame ? 'Hide them' : 'Show them'}
            </button>
          </p>
        )}
      </>
    )
  }

  const standInsSection = (preview: PortfolioLinkPreviewOut): ReactNode => {
    const funds = preview.rows.filter((row) => !row.public && row.part === 'all' && row.status !== 'removed')
    if (funds.length === 0) return null
    const sorted = [...securities].sort((a, b) => a.ticker.localeCompare(b.ticker))
    const carried = funds.some((row) => row.cost_source === 'carried')
    return (
      <section className="connections-link-section" aria-labelledby={`${ids}-stand-ins`}>
        <h3 id={`${ids}-stand-ins`} className="eyebrow">Stand-ins</h3>
        <div className="settings-scroll connections-link-funds" role="region" aria-label="Stand-ins" tabIndex={0}>
          <table className="data-table connections-link-table" aria-label="Funds with no public quote">
            <thead>
              <tr>
                <th scope="col">Fund</th>
                <th scope="col">Units (at price)</th>
                <th scope="col">Shown as</th>
                <th scope="col">Shares, now → after</th>
                <th scope="col">Cost basis</th>
              </tr>
            </thead>
            <tbody>
              {funds.map((row) => {
                const own = choices.positions[row.key]?.shown_as
                const value =
                  own !== undefined
                    ? own
                    : row.stand_in !== null
                      ? (row.ticker ?? '')
                      : row.status === 'needs_choice'
                        ? CHOOSE
                        : ''
                return (
                  <tr key={row.key}>
                    <td>
                      <span className="connections-link-holding">
                        <strong>{row.symbol}</strong>
                        {row.name !== null && <span className="settings-note">{row.name}</span>}
                      </span>
                    </td>
                    <td>
                      {row.stand_in !== null
                        ? `${formatShares(row.stand_in.units)} at ${perShare(row.stand_in.price)}`
                        : formatShares(row.after?.shares ?? null)}
                    </td>
                    <td>
                      <select
                        className="field-input"
                        aria-label={`Show ${row.symbol} as`}
                        value={value}
                        onChange={(event) => {
                          if (event.target.value !== CHOOSE) choosePosition(row, { shown_as: event.target.value })
                        }}
                      >
                        {value === CHOOSE && <option value={CHOOSE} disabled>Choose a ticker</option>}
                        <option value="">Itself, priced from each read</option>
                        {sorted.map((security) => (
                          <option key={security.id} value={security.ticker}>{`${security.ticker} · ${security.name}`}</option>
                        ))}
                      </select>
                      {own === undefined && row.stand_in?.suggested && <span className="badge">suggested</span>}
                    </td>
                    <td>{`${formatShares(row.before?.shares ?? null)} → ${formatShares(row.after?.shares ?? null)}`}</td>
                    <td>{row.cost_source === 'carried' ? costField(row) : formatCurrency(row.after?.cost ?? null)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {carried && (
          <p className="settings-note">
            Cost is kept in dollars, because the plan reports no cost of its own. The amount added since your last
            update is an estimate, at each day’s price. Correct it here once and it is carried from there.
          </p>
        )}
        {preview.dividends_removed > 0 && (
          <p className="settings-note">
            {`Dividends are not recorded on a stand-in; the ${preview.dividends_removed} already recorded ${preview.dividends_removed === 1 ? 'is' : 'are'} removed.`}
          </p>
        )}
      </section>
    )
  }

  const awardsSections = (preview: PortfolioLinkPreviewOut): ReactNode => {
    const awards = preview.awards
    if (awards === null) return null
    const espp = preview.rows.find((row) => row.part === 'espp')
    const rest = preview.rows.find((row) => row.part === 'rest')
    return (
      <>
        {espp !== undefined && (
          <section className="connections-link-section" aria-labelledby={`${ids}-espp`}>
            <h3 id={`${ids}-espp`} className="eyebrow">ESPP shares</h3>
            <p>
              {espp.before === null
                ? 'Not on the page now. '
                : `On the page now: ${formatShares(espp.before.shares)} shares at ${perShare(espp.before.avg_cost)}. `}
              {espp.after === null
                ? 'After: none.'
                : `After: ${formatShares(espp.after.shares)} shares at ${perShare(espp.after.avg_cost)}.`}
            </p>
            {awards.lots.length > 0 && (
              <table className="data-table connections-link-table" aria-label="ESPP lots still held">
                <thead>
                  <tr>
                    <th scope="col">Bought</th>
                    <th scope="col" className="num">Shares</th>
                    <th scope="col" className="num">Price</th>
                    <th scope="col" className="num">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {awards.lots.map((lot) => (
                    <tr key={`${lot.purchase_date}-${lot.units}`}>
                      <td>{formatDate(lot.purchase_date)}</td>
                      <td className="num">{formatShares(lot.units)}</td>
                      <td className="num">{perShare(lot.price)}</td>
                      <td className="num">{formatCurrency(lot.cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="settings-note">The average cost is what the ESPP page shows as average paid.</p>
          </section>
        )}
        {rest !== undefined && (
          <section className="connections-link-section" aria-labelledby={`${ids}-award`}>
            <h3 id={`${ids}-award`} className="eyebrow">Award shares</h3>
            <p>{awardRestWords(awards)}</p>
            <fieldset className="connections-link-choices">
              <legend>Cost of award shares</legend>
              {(
                [
                  ['close', 'The close on the day each vests'],
                  ['none', 'No cost'],
                ] as const
              ).map(([cost, label]) => (
                <label key={cost} className="connections-link-choice">
                  <input
                    type="radio"
                    name={`${ids}-award-cost`}
                    checked={choices.awardCost === cost}
                    onChange={() => chooseAwardCost(cost)}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
            {choices.awardCost === 'close' ? (
              <>
                {!awards.deposits_read && (
                  <p className="settings-note">{`The vests could not be read from ${by}: shares no vest explains are costed at the read’s price.`}</p>
                )}
                {rest.carried !== null && rest.carried.parts.length > 0 && (
                  <ul className="connections-link-parts">
                    {rest.carried.parts.map((part, index) => (
                      <li key={index}>
                        {part.on === null
                          ? `${formatShares(part.units)} no vest explains, at ${formatCurrency(part.close)} = ${formatCurrency(part.cost)}`
                          : `${formatDate(part.on)}: ${formatShares(part.units)}${part.of === null ? '' : ` of ${formatShares(part.of)}`} at ${formatCurrency(part.close)} = ${formatCurrency(part.cost)}`}
                      </li>
                    ))}
                  </ul>
                )}
                {rest.cost_source === 'carried' && costField(rest)}
              </>
            ) : (
              <p className="settings-note">
                A what-if sale on Taxes averages cost across accounts, so award shares at no cost lower the average
                there: they were counted as income when they vested.
              </p>
            )}
          </section>
        )}
      </>
    )
  }

  const body = (preview: PortfolioLinkPreviewOut): ReactNode => {
    if (!preview.ready) {
      return (
        <div className="connections-link-unready">
          <p>{preview.reason}</p>
          <BusyButton type="button" className="button" busy={reading} onClick={read}>
            Read balances now
          </BusyButton>
        </div>
      )
    }
    return (
      <>
        {preview.tiles !== null && (
          <section className="connections-link-section" aria-label="What changes today">
            <ul className="connections-link-tiles" aria-label="What changes">
              {tileWords(preview.tiles).map((tile) => (
                <li key={tile.key} data-tile={tile.key}>
                  <strong>{tile.count}</strong> {tile.text}
                </li>
              ))}
            </ul>
            <p className="connections-link-totals">
              <span>{moneyChange('Cost basis', preview.cost_before, preview.cost_after)}</span>
              <span>{moneyChange('Value at today’s prices', preview.value_before, preview.value_after)}</span>
            </p>
          </section>
        )}
        {changesSection(preview)}
        {standInsSection(preview)}
        {awardsSections(preview)}
        {preview.left_out.map((entry) => (
          <p key={entry.symbol} className="settings-note">{leftOutWords(entry)}</p>
        ))}
      </>
    )
  }

  const named = choices.account === '' ? 'a new Portfolio account' : choices.account
  const accounts = choices.two && choices.rest !== '' ? `${choices.account} and ${choices.rest}` : choices.account

  return (
    <Dialog
      id={`settings:portfolio-link-${external.id}`}
      open={open}
      title={linkTitle(named)}
      subtitle={
        view !== null && view.ready
          ? linkSubtitle(view.institution, view.account_name, view.read_at, view.read_on)
          : linkSubtitle(institution, external.name, null, null)
      }
      size="l"
      busy={saving}
      unsaved={unsaved}
      onClose={onClose}
    >
      <form
        className="connections-link"
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        {choices.account !== '' && (
          <p className="form-rules">
            {`From now on every read sets each holding in ${accounts} to the shares and average cost ${by} reports. This is what changes today; after this it happens on its own, and a figure you set yourself is left alone until the 1st of the next month.`}
          </p>
        )}
        <section className="connections-link-accounts" aria-label="Accounts">
          {linked !== null && <p className="settings-note">{linkedAccountsNote(accountName(external), linked, account)}</p>}
          {linked === null && accountField('account', 'Portfolio account', 'New account’s name')}
          {linked === null && awardsPossible && (
            <fieldset className="connections-link-choices">
              <legend className="visually-hidden">How the employer’s shares are kept</legend>
              <label className="connections-link-choice">
                <input type="radio" name={`${ids}-two`} checked={!choices.two} onChange={() => update({ two: false })} />
                One account
              </label>
              <label className="connections-link-choice">
                <input type="radio" name={`${ids}-two`} checked={choices.two} onChange={() => update({ two: true })} />
                ESPP shares and award shares in two accounts
              </label>
            </fieldset>
          )}
          {linked === null && choices.two && accountField('rest', 'Award shares go to', 'New award account’s name')}
        </section>
        {view !== null && view.ready && view.new_accounts.length > 0 && (
          <p className="settings-note">
            {`${view.new_accounts.join(' and ')} ${view.new_accounts.length === 1 ? 'is a new Portfolio account' : 'are new Portfolio accounts'}, made when you save.`}
          </p>
        )}
        {bodyKey === null && choices.account === '' && (
          <p className="settings-note">Name the new Portfolio account to see what changes.</p>
        )}
        {current?.kind === 'refused' && <p role="alert" className="save-status save-status-error">{current.message}</p>}
        {current?.kind === 'failed' && (
          <FeedBanner error={current.message} retry={() => setAttempt((count) => count + 1)} retryLabel="Ask again" />
        )}
        {view === null && bodyKey !== null && current === null && (
          <p className="settings-note" role="status">Working out what changes…</p>
        )}
        {view !== null && (
          <div className="connections-link-preview" aria-busy={(bodyKey !== null && current === null) || undefined}>
            {body(view)}
          </div>
        )}
        <div className="dialog-foot">
          {/* Quiet until the choices as they stand have been previewed and are ready: a save sends exactly
              the body that was shown. */}
          <BusyButton type="submit" className="button button-primary" busy={saving} inert={quiet}>
            {saveLabel(named, choices.two)}
          </BusyButton>
          <BusyButton type="button" className="button" inert={saving} onClick={onClose}>
            Cancel
          </BusyButton>
          {saveError !== null && <span role="alert" className="save-status save-status-error">{saveError}</span>}
        </div>
      </form>
    </Dialog>
  )
}

