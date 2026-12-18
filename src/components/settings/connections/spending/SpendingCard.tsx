import { useEffect, useRef, useState } from 'react'
import { Tags } from 'lucide-react'
import { Link } from 'react-router-dom'
import { describeError } from '../../../../api/client'
import { fetchCategories } from '../../../../api/spending'
import {
  fetchSpendingFeed,
  type CategoryMapRow,
  type SpendingFeedAccount,
  type SpendingFeedOverview,
} from '../../../../api/spendingFeed'
import type { CategoryOut, PersonOut } from '../../../../types/api'
import Feed from '../../../shell/Feed'
import SectionHeading from '../SectionHeading'
import CategoryMapList from './CategoryMapList'
import CompareTable from './CompareTable'
import CountsTable from './CountsTable'
import RulesList from './RulesList'
import { INACTIVE_SENTENCE, headSentence, placeLink, unplacedSentence } from './spendingWords'

interface Loaded {
  card: SpendingFeedOverview
  /** Every category, retired ones included: a list row or a rule may still name one. */
  categories: CategoryOut[]
}

/**
 * Spending (spending-from-transactions spec §10): which linked accounts count as spending, how
 * Plaid's categories become the reader's, the reader's rules, and how the transactions compare with
 * what was entered. A card of the Connections page, drawn when a provider is set up.
 *
 * It reads `GET /connections/spending` (and the categories it names) itself: on mount, after each of
 * its own writes, and whenever `refreshKey` changes — the page bumps it each time its own overview is
 * read again; after each write it also tells the page (`onChanged`), whose list of what needs the
 * reader a write can move. A failed read is this card's own banner with a Retry, never the page's: the logins,
 * coverage and recording cards go on working. Like the page, it computes no money the books keep.
 */
export default function SpendingCard({
  people,
  refreshKey,
  onChanged,
  onSummary,
}: {
  people: PersonOut[]
  refreshKey: number
  /** After each of the card's own writes: the page reads what needs the reader again. */
  onChanged?: () => void
  /** Share this card's accepted read with the page header. A failed read must not imply zero work. */
  onSummary?: (card: SpendingFeedOverview | null) => void
}) {
  const [data, setData] = useState<Loaded | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const seqRef = useRef(0)
  // Bumped by each of the card's own writes: the comparison's figures follow them.
  const [writes, setWrites] = useState(0)

  // A plain function over stable setters, called from the effect, Retry and every write (the house
  // idiom). Only the newest read is applied: a write's re-read outranks an older one still out. It
  // sets no state before its answer, so the effect may call it; `load` is the same read shown as
  // under way (the dimmed card, or the ghost after a failed first read).
  const read = (): Promise<void> => {
    const seq = ++seqRef.current
    return Promise.all([fetchSpendingFeed(), fetchCategories()])
      .then(([card, categories]) => {
        if (seq !== seqRef.current) return
        setData({ card, categories })
        onSummary?.(card)
        setError(null)
      })
      .catch((err: unknown) => {
        if (seq !== seqRef.current) return
        onSummary?.(null)
        setError(describeError(err, 'the spending settings'))
      })
      .finally(() => {
        if (seq === seqRef.current) setBusy(false)
      })
  }

  const load = (): Promise<void> => {
    setBusy(true)
    return read()
  }

  useEffect(() => {
    void read()
    // `read` is a plain function over stable setters (house idiom): the page's re-read is the trigger.
  }, [refreshKey])

  /** The card with one account, or one list row, replaced by the server's answer for it: shown at
   *  once, then the whole card is read again for the counts the change moved. */
  const withAccount = (saved: SpendingFeedAccount) => {
    setData((current) =>
      current === null
        ? current
        : {
            ...current,
            card: {
              ...current.card,
              accounts: current.card.accounts.map((account) =>
                account.connection_account_id === saved.connection_account_id ? saved : account,
              ),
            },
          },
    )
    setWrites((count) => count + 1)
    onChanged?.()
    void load()
  }
  const withRow = (saved: CategoryMapRow) => {
    setData((current) =>
      current === null
        ? current
        : {
            ...current,
            card: { ...current.card, category_map: current.card.category_map.map((row) => (row.pfc === saved.pfc ? saved : row)) },
          },
    )
    setWrites((count) => count + 1)
    onChanged?.()
    void load()
  }
  /** A rule went, or may have (a refusal still reads again). */
  const afterRuleRemoval = () => {
    setWrites((count) => count + 1)
    onChanged?.()
    return load()
  }

  return (
    <section className="card span-12 connections-spending" id="spending" tabIndex={-1} aria-labelledby="connections-spending-title">
      <SectionHeading id="connections-spending-title" title="Spending" />
      <Feed
        data={data}
        error={error}
        busy={busy}
        staleNoun="the spending card"
        retry={() => void load()}
        retryLabel="Retry the spending settings"
        skeleton={{ height: 180, label: 'Loading the spending settings' }}
      >
        {({ card, categories }) => {
          // Nothing linked that could give transactions: what the card would do, and when it starts.
          if (!card.active && card.accounts.length === 0) return <p className="settings-note">{INACTIVE_SENTENCE}</p>
          const unplaced = unplacedSentence(card.counts.unplaced)
          const place = placeLink(card)
          return (
            <div className="connections-spending-body">
              <p className="settings-note connections-spending-head">
                <span>{headSentence(card)}</span>{unplaced !== null && ' '}
                {unplaced !== null && (
                  <span className="connections-unplaced">
                    <Tags size={17} aria-hidden="true" />
                    <strong>{unplaced}</strong> <Link to={place.to}>{place.text}</Link>
                  </span>
                )}
              </p>
              <CountsTable accounts={card.accounts} feeds={card.feeds} onSaved={withAccount} />
              {card.category_map.length > 0 && (
                <CategoryMapList rows={card.category_map} categories={categories} onSaved={withRow} />
              )}
              <RulesList rules={card.rules} categories={categories} people={people} onRemoved={afterRuleRemoval} />
              <CompareTable categories={categories} version={`${refreshKey}:${writes}`} />
            </div>
          )
        }}
      </Feed>
    </section>
  )
}
