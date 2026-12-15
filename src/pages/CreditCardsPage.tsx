import { LocalSectionNav, LocalSectionPanel, useLocalSections } from '../components/shell/LocalSections'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { describeError } from '../api/client'
import {
  fetchCreditCards,
  fetchRewardCategories,
  fetchRewardRates,
  putRewardRates,
} from '../api/creditCards'
import { fetchHousehold } from '../api/household'
import { fetchAccounts } from '../api/netWorth'
import { fetchCategories, fetchMatrix } from '../api/spending'
import { getSnapshot, setSnapshot } from '../api/snapshotCache'
import ChartCard from '../components/ChartCard'
import { SELECTION_UNITS } from '../charts/selectionUnits'
import StatTile from '../components/StatTile'
import CardDetail from '../components/creditcards/CardDetail'
import CardsPanel from '../components/creditcards/CardsPanel'
import type { CardsPanelHandle } from '../components/creditcards/CardsPanel'
import CategoriesPanel from '../components/creditcards/CategoriesPanel'
import RewardsMatrix from '../components/creditcards/RewardsMatrix'
import PageFrame from '../components/shell/PageFrame'
import ScopeBar from '../components/shell/ScopeBar'
import { useScope } from '../components/shell/useScope'
import { cardValueChartOption, cardValueCsv } from '../components/creditcards/cardValueChartOptions'
import {
  creditLineChartOption,
  creditLineCsv,
  limitMonths,
} from '../components/creditcards/creditLineChartOptions'
import {
  enteredMonthCounts,
  householdAdvantage,
  optimize,
  ownerMatches,
  resolveWeights,
  suggestedAnnualSpend,
  toMathCards,
  toMathCategories,
  toMathRates,
  verdictKind,
} from '../components/creditcards/rewardsMath'
import { tieReason } from '../components/creditcards/verdictCopy'
import VerdictSummary from '../components/creditcards/VerdictSummary'
import type {
  AccountOut,
  CategoryOut,
  CreditCardOut,
  PersonOut,
  RewardCategoryOut,
  RewardRateOut,
  RewardRatePut,
  SpendingMatrix,
} from '../types/api'
import { formatCurrency } from '../utils/format'
import { currentMonthIso } from '../utils/months'
import '../components/panels.css'
import '../theme/refined.css'
import './CreditCardsPage.css'

const SNAPSHOT_KEY = 'credit-cards'

interface CreditCardsSnapshot {
  cards: CreditCardOut[]
  categories: RewardCategoryOut[]
  rates: RewardRateOut[]
  spendingCategories: CategoryOut[]
  matrix: SpendingMatrix
  accounts: AccountOut[]
}

const PAGE_SECTIONS = [{"id":"rewards","label":"Rewards"},{"id":"lines","label":"Credit lines"},{"id":"manage","label":"Manage"}] as const

export default function CreditCardsPage() {
  const views = useLocalSections(PAGE_SECTIONS, 'rewards', { resolveLegacy: ({ searchParams, hash }) => searchParams.get('add') === '1' || hash.includes('card-name') || hash.includes('categories') ? 'manage' : hash.includes('credit-line') ? 'lines' : null })
  // The header's "+ Add card" (2026-12-08 manage tabs redesign spec §1.6; 2026-12-09 dialog surfaces
  // spec §4 #4, §10.3): the press switches to Manage; the roster's form opens in its dialog, caret in
  // Card name, once that switch has landed — the roster's handle is attached by then, even when the
  // switch is what mounts it. The dialog stands over the page, so it waits for no scroll: the frame
  // in which LocalSections restores Manage's own depth runs under it. A microtask, not the effect
  // itself: openAdd opens with flushSync, which React refuses inside an effect. A press on Manage
  // itself is still a navigation (it drops ?card=), so the same commit carries it.
  const location = useLocation()
  const cardsPanel = useRef<CardsPanelHandle>(null)
  const addPending = useRef(false)
  useEffect(() => {
    if (!addPending.current || views.section !== 'manage') return
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled) return
      addPending.current = false
      cardsPanel.current?.openAdd()
    })
    return () => {
      cancelled = true
    }
  }, [location.key, views.section])
  const cached = getSnapshot<CreditCardsSnapshot>(SNAPSHOT_KEY)
  const [cards, setCards] = useState<CreditCardOut[] | null>(cached?.cards ?? null)
  const [categories, setCategories] = useState<RewardCategoryOut[] | null>(
    cached?.categories ?? null,
  )
  const [rates, setRates] = useState<RewardRateOut[] | null>(cached?.rates ?? null)
  const [spendingCategories, setSpendingCategories] = useState<CategoryOut[]>(
    cached?.spendingCategories ?? [],
  )
  const [matrix, setMatrix] = useState<SpendingMatrix | null>(cached?.matrix ?? null)
  const [accounts, setAccounts] = useState<AccountOut[]>(cached?.accounts ?? [])
  // `loading` starts true on purpose: a seeded grid renders full and dims under
  // `loading-dim is-loading` until the mount revalidation resolves — the house
  // revalidation cue. The `!loading &&` empty-notes cannot flash during that window
  // because each one only renders when its data half is absent, and the seed fills them.
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [fromCache, setFromCache] = useState(cached !== undefined)
  // Owner comes from the URL; a fresh page opens on the whole household.
  const { scope } = useScope({ owner: true })
  const owner = scope.owner

  // The roster rides its OWN fetch, outside the six-call snapshot: it changes once a year,
  // and folding it into the snapshot would invalidate every cached cards payload
  // (NetWorthPage's fetchHousehold pattern). A failure degrades to no roster — the owner
  // select then offers Joint alone and the chips do not render.
  const [people, setPeople] = useState<PersonOut[]>([])
  useEffect(() => {
    fetchHousehold()
      .then((data) => setPeople(data.people))
      .catch(() => setPeople([]))
  }, [])
  const orderedPeople = useMemo(
    () => [...people].sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || a.id - b.id),
    [people],
  )

  // Drill-in: ?card=<slug> — the SpendingPage ?month= grammar (replace, not push).
  const [searchParams, setSearchParams] = useSearchParams()
  const cardParam = searchParams.get('card')
  const setCardParam = (slug: string | null) => {
    setSearchParams(
      (current) => {
        const copy = new URLSearchParams(current)
        if (slug === null) copy.delete('card')
        else copy.set('card', slug)
        return copy
      },
      { replace: true },
    )
  }

  // Many things trigger a load (mount, retry, both Manage panels, the drill-in) and the six
  // requests are not ordered, so a slow earlier load must never overwrite a later one
  // (PortfolioPage's seqRef). A reorder's Undo made that race everyday: the drop's reload,
  // still out when the Undo's landed, put the dropped order back over the restored one
  // (2026-09-23 drag-to-reorder, lane R5's Edge check).
  const loadSeq = useRef(0)
  const load = useCallback(() => {
    const seq = ++loadSeq.current
    return Promise.all([
      fetchCreditCards(),
      fetchRewardCategories(),
      fetchRewardRates(),
      fetchCategories(),
      fetchMatrix(),
      fetchAccounts(),
    ])
      .then(([cardsData, categoriesData, ratesData, spendingData, matrixData, accountsData]) => {
        if (seq !== loadSeq.current) return
        const snapshot: CreditCardsSnapshot = {
          cards: cardsData,
          categories: categoriesData,
          rates: ratesData,
          spendingCategories: spendingData,
          matrix: matrixData,
          accounts: accountsData,
        }
        const previous = getSnapshot<CreditCardsSnapshot>(SNAPSHOT_KEY)
        setSnapshot(SNAPSHOT_KEY, snapshot)
        setError(null)
        if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(snapshot))
          return
        setFromCache(false)
        setCards(cardsData)
        setCategories(categoriesData)
        setRates(ratesData)
        setSpendingCategories(spendingData)
        setMatrix(matrixData)
        setAccounts(accountsData)
      })
      .catch((err: unknown) => {
        if (seq !== loadSeq.current) return
        setError(describeError(err, 'credit cards'))
      })
      .finally(() => {
        // Only the newest load lifts the revalidation dim: an older one settling first would
        // lift it while the page is still waiting for the data it will show.
        if (seq === loadSeq.current) setLoading(false)
      })
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const beginLoad = () => {
    setLoading(true)
    setError(null)
  }

  const activeCategories = useMemo(
    () => (categories ?? []).filter((c) => c.is_active),
    [categories],
  )

  const activeCard = useMemo(
    () => (cardParam === null ? null : ((cards ?? []).find((c) => c.slug === cardParam) ?? null)),
    [cards, cardParam],
  )

  const householdCards = useMemo(() => (cards ?? []).filter((c) => c.is_active), [cards])
  // A card's credit-line colour is its rank by id among these — the household's ACTIVE cards,
  // every person's included (2026-09-23 drag-to-reorder spec §7, as amended at lane R5's
  // review): no reorder and no person scope repaints a card, the page chart and a card's
  // drill-in agree, and an archived card holds no slot (ids only grow, so archived cards
  // holding slots for ever would turn a new card grey). Archiving repaints the others once.
  const colorRankIds = useMemo(() => householdCards.map((card) => card.id), [householdCards])
  const scopedCards = useMemo(
    () => householdCards.filter((c) => ownerMatches(c.person_id, owner)),
    [householdCards, owner],
  )
  // ONE filter point for the whole page: the roster table, the matrix, the four KPI tiles,
  // the card-value bars and the credit-line history all read this or a memo derived from it.
  //
  // The DRILL opts out on purpose — and now visibly so: the owner chips live in the sticky
  // scope row, which stays on screen while a card is open, so the page shows a scope the
  // detail below it is deliberately ignoring. That asymmetry is the right one. The drill
  // answers "is THIS card worth keeping", which is a question about the whole lineup: a
  // person chip left active must not make another owner's card fall out of the optimizer and
  // silently zero the marginal. The only other reason a card has no value is that it is
  // archived, and the detail says exactly that in words.
  const activeCards = activeCard === null ? scopedCards : householdCards

  const suggested = useMemo(
    () => (matrix ? suggestedAnnualSpend(matrix) : new Map<number, number>()),
    [matrix],
  )
  // The same window's ENTERED months per category — the denominator the weight caption
  // names, so the panel never has to guess what a figure was divided by (audit item 6).
  const enteredMonths = useMemo(
    () => (matrix ? enteredMonthCounts(matrix) : new Map<number, number>()),
    [matrix],
  )
  // ONE weight rule for the page (shared suggestions split across the rows mapped to
  // them) — the Categories panel labels its column from the same function.
  const weights = useMemo(() => resolveWeights(categories ?? [], suggested), [categories, suggested])
  // How many matrix rows actually carry dollars. Zero is a SETUP state, not a verdict:
  // every marginal is $0 by construction, so the $ tiles, the keep/drop bars and the verdict
  // footer would all be reporting the absence of weights as if it were the absence of value
  // (production, 2026-09-03: six cards, five called "droppable", no weights).
  const weightedCount = useMemo(
    () => activeCategories.filter((c) => (weights.get(c.id) ?? null) !== null).length,
    [activeCategories, weights],
  )
  const hasWeights = weightedCount > 0
  const unweightedCount = activeCategories.length - weightedCount

  const result = useMemo(
    () =>
      optimize(
        toMathCards(activeCards),
        toMathCategories(categories ?? [], weights),
        toMathRates(rates ?? []),
      ),
    [activeCards, categories, rates, weights],
  )

  // Scope-INDEPENDENT by design: "is merging our wallets worth it" is a household question,
  // and the answer must not change because a chip is filtering the table below it.
  const advantage = useMemo(
    () =>
      householdAdvantage(
        toMathCards(householdCards),
        toMathCategories(categories ?? [], weights),
        toMathRates(rates ?? []),
      ),
    [householdCards, categories, rates, weights],
  )

  const ownerNames = useMemo(
    () => new Map(orderedPeople.map((p) => [p.id, p.name])),
    [orderedPeople],
  )

  const closeDetail = (cardId: number) => {
    setCardParam(null)
    // Hand focus back to the column header that opened the drill (house hand-off).
    setTimeout(() => document.getElementById(`card-col-${cardId}`)?.focus(), 0)
  }

  const saveRates = (puts: RewardRatePut[]) => {
    if (puts.length === 0) return Promise.resolve()
    setBusy(true)
    return putRewardRates(puts)
      .then((fresh) => {
        setRates(fresh) // the PUT returns the full post-save list — no refetch
      })
      .finally(() => setBusy(false))
  }

  const kpis = useMemo(() => {
    if (!cards) return null
    const totalLine = activeCards.reduce(
      (acc, card) => acc + (card.current_limit === null ? 0 : Number(card.current_limit)),
      0,
    )
    return {
      totalLine,
      optimal: result.optimalTotal,
      net: result.lineupNet,
      count: activeCards.length,
    }
  }, [cards, activeCards, result])

  // One verdict per card (2026-09-23 spec §B6) — the bars, the table twin and the footer all
  // read these rows, so they cannot disagree about a card.
  const valueRows = useMemo(() => {
    const cardName = (id: number) => (cards ?? []).find((c) => c.id === id)?.name ?? `#${id}`
    const categoryName = (id: number) =>
      (categories ?? []).find((c) => c.id === id)?.name ?? `#${id}`
    return [...result.cardValues]
      .sort((a, b) => b.net - a.net)
      .map((v) => ({
        cardId: v.cardId,
        name: cardName(v.cardId),
        marginal: v.marginal,
        credits: v.countedCredits,
        fee: v.annualFee,
        net: v.net,
        kind: verdictKind(v),
        // The tie behind a $0 marginal (tieReason, the drill-in's rule too), shortened for a
        // footer line and a tooltip.
        ties: tieReason(v, result, cardName, categoryName, 2),
      }))
  }, [result, cards, categories])
  const valueOption = useMemo(
    () => (valueRows.length ? cardValueChartOption(valueRows) : null),
    [valueRows],
  )

  // The user's legend picks, mirrored back into the option (F9): a revalidation rebuilds it,
  // and without this every hidden card's line would come back.
  const [lineLegend, setLineLegend] = useState<Record<string, boolean>>({})
  const lineCards = useMemo(
    () =>
      activeCards
        .filter((card) => card.limit_events.length > 0)
        // The id keys each line's colour, so a reorder never repaints a card (2026-09-23
        // drag-to-reorder spec §7); the list order still sets the series and legend order.
        .map((card) => ({ id: card.id, name: card.name, events: card.limit_events })),
    [activeCards],
  )
  const lineMonths = useMemo(() => limitMonths(lineCards, currentMonthIso()), [lineCards])
  const lineOption = useMemo(
    () =>
      lineCards.length > 0
        ? creditLineChartOption(lineCards, lineMonths, {
            includeTotal: lineCards.length > 1,
            selected: lineLegend,
            rankIds: colorRankIds,
          })
        : null,
    [lineCards, lineMonths, lineLegend, colorRankIds],
  )

  return (
    <div className="page credit-cards-page refined-page">
      <PageFrame
        title="Credit cards"
        sections={<LocalSectionNav state={views} label="CreditCards views" onChange={(section, options) => views.setSection(section, { ...options, removeParams: ['card'] })} />}
        actions={
          <button
            className="button button-primary"
            aria-haspopup="dialog"
            onClick={() => {
              addPending.current = true
              views.setSection('manage', { removeParams: ['card'] })
            }}
          >
            + Add card
          </button>
        }
        scopeRow={
          // What "whose" MEANS here is page-specific — a joint CARD is held by either of
          // you — so the sentence rides in the bar's own ⓘ. Standing beside it as a second
          // ⓘ (which is where it started) put two of them side by side once the bar grew a
          // default explanation of its own.
          activeCard === null ? <ScopeBar
            owner
            ownerHint="Each person's view includes only their own cards. Joint shows only shared cards; All includes everyone. Rewards, credit lines and the card roster follow this filter. Card details compare against the whole household."
          /> : undefined
        }
        resource={{
          // `cards === null` is the first-payload sentinel: a seeded snapshot fills it before
          // the first paint, so a revalidation never falls back to the skeleton.
          status: cards === null ? (error !== null ? 'error' : 'loading') : 'ready',
          error,
          busy: loading,
          fromCache,
          retry: () => {
            beginLoad()
            load()
          },
        }}
        skeleton={{ tiles: { count: 4, delta: false, className: 'metric-strip' }, cards: [{ span: 12, height: 320 }, { span: 12, height: 260 }] }}
      >
        {activeCard ? (
          <CardDetail
            key={activeCard.id}
            card={activeCard}
            result={result}
            rates={rates ?? []}
            categories={categories ?? []}
            accounts={accounts}
            lineup={activeCards}
            rankIds={colorRankIds}
            busy={busy}
            weighted={hasWeights}
            onClose={() => closeDetail(activeCard.id)}
            onChanged={load}
          />
        ) : (
          <>
            {/* Tiles belong to a view's summary (2026-09-13 polish §12): Rewards and Credit lines
                read the lineup; Manage edits it and gets none. Five tiles when the household
                advantage shows: a five-tile row (2026-09-25 polish spec §4.2), never 4 + 1. */}
            {kpis && views.section !== 'manage' && (
              <div className={advantage !== null ? 'kpi-row kpi-row-5 metric-strip' : 'kpi-row metric-strip'}>
                <StatTile
                  label="Total credit line"
                  value={formatCurrency(kpis.totalLine)}
                  hint="Sum of every active card's current limit."
                />
                {/* A dash, not "$0.00/yr", until at least one category has a weight — a
                    zero here would be the absence of setup wearing the costume of a figure. */}
                <StatTile
                  label="Optimal rewards (est.)"
                  value={hasWeights ? `${formatCurrency(kpis.optimal)}/yr` : '—'}
                  hint={
                    hasWeights
                      ? "What the whole lineup earns per year if every weighted category goes on its best card. An estimate from your spend weights — actual card usage isn't tracked."
                      : 'No category has a spend weight yet, so there is nothing to add up. In Manage, map each reward category to a spending category or type an annual spend in Categories & weights.'
                  }
                />
                <StatTile
                  label="Net after fees (est.)"
                  value={hasWeights ? `${formatCurrency(kpis.net)}/yr` : '—'}
                  hint={
                    hasWeights
                      ? 'Optimal rewards plus counted credits minus annual fees, across active cards.'
                      : 'Needs spend weights first — without them this would just be credits minus fees.'
                  }
                />
                <StatTile
                  label="Active cards"
                  value={String(kpis.count)}
                  hint="Archived cards keep their history but sit outside the matrix and the math."
                />
                {/* ABSENT rather than zero when it has nothing honest to say (spec §6): one
                    person owning every card has no merge to price, and fees can make the
                    merge genuinely lose. */}
                {advantage !== null && (
                  <StatTile
                    label="Household wallet advantage"
                    value={`${formatCurrency(advantage)}/yr`}
                    delta="beats the best single wallet"
                    tone="positive"
                    hint="Both wallets are priced the same way — optimal rewards plus counted credits minus every annual fee in that wallet — and a single-owner wallet is that person's cards PLUS the joint ones, because either of you can hold a joint card. Hidden when only one person holds cards, or when merging doesn't win."
                  />
                )}
              </div>
            )}

            {/* No `loading-dim` here any more — the frame dims the whole body while it revalidates. */}
            <div className="card-grid">
<LocalSectionPanel state={views} section="rewards" className="span-12 card-grid">
{activeCards.length > 0 && activeCategories.length > 0 ? (
                <RewardsMatrix
                  cards={activeCards}
                  categories={activeCategories}
                  rates={rates ?? []}
                  result={result}
                  weights={weights}
                  ownerNames={ownerNames}
                  busy={busy}
                  onCardClick={(card) => setCardParam(card.slug)}
                  onSaveRates={saveRates}
                />
              ) : (
                !loading &&
                !error && (
                  <div className="card span-12">
                    <h2 className="eyebrow">Rewards matrix</h2>
                    <div className="empty-note">
                      The matrix appears once there is at least one active card and one category —
                      add a card in Manage
                      {cards !== null && (categories ?? []).length === 0
                        ? ' and seed the categories'
                        : ''}
                      .
                      {' '}<button type="button" className="button" onClick={() => views.setSection('manage')}>Manage cards and categories</button>
                    </div>
                  </div>
                )
              )}
              <ChartCard inlineTools
                title="Is each card worth keeping? (est.)"
                hint="Marginal value (optimal lineup with the card minus without it) plus counted credits minus the annual fee. Green earns its keep. Red costs you money: a fee bigger than what the card brings back. Grey is free to keep: no fee (or one its credits cover) and nothing extra on these weights — often because it ties another card's rate, and closing it would only give up available credit and credit history. Needs at least one weighted category to say anything."
                ariaLabel="Horizontal bars of each card's estimated net annual value"
                option={hasWeights ? valueOption : null}
                empty={
                  hasWeights
                    ? 'No cards to value yet.'
                    : 'No spend weights yet, so the optimizer values every card at $0 and nothing on this page is a verdict. Open Manage → Categories & weights to edit each reward category and either pick its spending category — its trailing 12-month spend becomes the weight, split evenly when several rows share one — or type an annual spend override. Rows with neither stay out of the $ math.'
                }
                exportName="card-value"
                selectionUnit={SELECTION_UNITS.cardValue}
                csv={() => cardValueCsv(valueRows)}
                height={Math.max(140, valueRows.length * 34 + 70)}
                footer={
                  hasWeights && valueRows.length > 0 ? (
                    <VerdictSummary entries={valueRows} unweightedCount={unweightedCount} />
                  ) : undefined
                }
              />
</LocalSectionPanel>
<LocalSectionPanel state={views} section="lines" className="span-12 card-grid">
              <ChartCard inlineTools
                scrollLegend
                title="Credit line history"
                hint="Each card's limit as a step line — level between changes, stepping at each dated event — plus the total line across active cards."
                ariaLabel="Step chart of credit limits over time per card, with the total"
                option={lineOption}
                empty="No limit history yet — open a card's details and add its opening credit line."
                exportName="credit-lines"
                selectionUnit={SELECTION_UNITS.creditLine}
                csv={() => creditLineCsv(lineCards, lineMonths)}
                height={300}
                onLegendChange={(selected) =>
                  setLineLegend((current) => ({ ...current, ...selected }))
                }
              />
</LocalSectionPanel>
<LocalSectionPanel state={views} section="manage" className="span-12 card-grid">
{cards !== null && (
                <CardsPanel
                  ref={cardsPanel}
                  cards={cards}
                  owner={owner}
                  accounts={accounts}
                  people={orderedPeople}
                  onChanged={load}
                />
              )}
{categories !== null && (
                <CategoriesPanel
                  categories={categories}
                  cards={cards ?? []}
                  spendingCategories={spendingCategories}
                  suggested={suggested}
                  enteredMonths={enteredMonths}
                  onChanged={load}
                />
              )}
</LocalSectionPanel>
</div>
          </>
        )}
      </PageFrame>
    </div>
  )
}
