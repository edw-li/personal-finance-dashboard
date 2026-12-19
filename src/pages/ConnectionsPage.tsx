import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDown, CircleAlert, Plus, RefreshCw } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { describeError } from '../api/client'
import {
  fetchConnections,
  syncConnections,
  type ConnectionAccountOut,
  type ConnectionsOverviewOut,
  type PortfolioLinkOut,
} from '../api/connections'
import { fetchHousehold } from '../api/household'
import { fetchAccounts } from '../api/netWorth'
import { fetchPortfolioAccounts, fetchSecurities } from '../api/portfolio'
import type { SpendingFeedOverview } from '../api/spendingFeed'
import { setSnapshot } from '../api/snapshotCache'
import InfoHint from '../components/InfoHint'
import RowActions from '../components/RowActions'
import BusyButton from '../components/feedback/BusyButton'
import { flashElement } from '../components/feedback/reveal'
import { useLatest } from '../components/reorder/useLatest'
import AddLoginDialog from '../components/settings/connections/AddLoginDialog'
import ConnectionsSummary from '../components/settings/connections/ConnectionsSummary'
import SectionHeading from '../components/settings/connections/SectionHeading'
import CoverageTable from '../components/settings/connections/CoverageTable'
import LoginsTable, { type PortfolioChoice } from '../components/settings/connections/LoginsTable'
import { usePendingSignIn } from '../components/settings/connections/pendingSignIn'
import PendingSignInNotice from '../components/settings/connections/PendingSignInNotice'
import PortfolioLinkDialog from '../components/settings/connections/PortfolioLinkDialog'
import { keptBy } from '../components/settings/connections/portfolioWords'
import RecentReads from '../components/settings/connections/RecentReads'
import RecordingSwitch, { type RecordingSetting } from '../components/settings/connections/RecordingSwitch'
import { PORTAL_PARAMS, fromPortal, portalAnswer, takeReturning } from '../components/settings/connections/returning'
import SpendingCard from '../components/settings/connections/spending/SpendingCard'
import UnlinkDialog from '../components/settings/connections/UnlinkDialog'
import { useLinking } from '../components/settings/connections/useLinking'
import { asSentence, failureWords, syncResult } from '../components/settings/connections/words'
import { FeedBanner } from '../components/shell/Feed'
import { CONNECTIONS_ATTENTION_SNAPSHOT } from '../components/shell/navTasks'
import PageFrame from '../components/shell/PageFrame'
import { useToast } from '../components/ToastProvider'
import { useArrivalValue } from '../components/useArrivalParam'
import type { AccountOut, PersonOut, PortfolioAccountOut, SecurityOut } from '../types/api'
import '../components/panels.css'
import '../theme/refined.css'
// The settings family sheet: the page's parts were Settings cards' and keep that grammar
// (.settings-note, .settings-scroll, .settings-card-actions and the connections block).
import '../components/settings/settings.css'
import './ConnectionsPage.css'

/** What the Portfolio column offers beside the overview: the Portfolio accounts and the securities. */
interface PortfolioLists {
  accounts: PortfolioAccountOut[]
  securities: SecurityOut[]
}

/** Read with the overview, but never in its way: without them the column still offers what the overview
 *  names (a link's own account, New Portfolio account…), so a failure here is not the page's. */
function readPortfolioLists(): Promise<PortfolioLists | null> {
  return Promise.all([fetchPortfolioAccounts(), fetchSecurities()])
    .then(([accounts, securities]) => ({ accounts, securities }))
    .catch(() => null)
}

/** The Portfolio dialog open (or closing) on one external account (portfolio positions spec §9.2–§9.3).
 *  `link` is the link as the unlink dialog opened on it, kept while it closes. */
interface PortfolioDialog {
  id: number
  mode: 'link' | 'unlink'
  account: string | null
  link: PortfolioLinkOut | null
  open: boolean
}

/** The overview with one external account replaced by the server's answer for it. */
function withAccount(overview: ConnectionsOverviewOut, saved: ConnectionAccountOut): ConnectionsOverviewOut {
  return {
    ...overview,
    connections: overview.connections.map((login) => ({
      ...login,
      accounts: login.accounts.map((external) => (external.id === saved.id ? saved : external)),
    })),
  }
}

// The Recording card's two switches (spec §11.5; spending-from-transactions spec §10.6), in order.
const RECORDING_SWITCHES: { setting: RecordingSetting; day: string; label: string; note: string }[] = [
  {
    setting: 'auto_record',
    day: '1st',
    label: 'Record each month’s balances',
    note: 'The dashboard fills in what it read and carries the rest forward. You still review and confirm the month. It never changes a month you have typed in or closed.',
  },
  {
    setting: 'auto_record_spending',
    day: '5th',
    label: 'Record each month’s spending',
    note: 'On the 5th the dashboard fills in last month’s spending and take-home from your transactions. You still confirm the month. It never changes a month you have typed in or closed.',
  },
]

/** The overview with each switch whose save was answered after read `seq` began kept as saved. */
function keepSavedSwitches(
  read: ConnectionsOverviewOut,
  saved: Partial<Record<RecordingSetting, { through: number; value: boolean }>>,
  seq: number,
): ConnectionsOverviewOut {
  let current = read
  for (const [setting, kept] of Object.entries(saved) as [RecordingSetting, { through: number; value: boolean }][]) {
    if (seq <= kept.through) current = { ...current, [setting]: kept.value }
  }
  return current
}

/**
 * Connections (2026-12-17 account connections spec §11): where logins at banks and brokerages are
 * linked, each external account is pointed at the dashboard account it fills, and every dashboard
 * account's way of updating is listed. A page of its own beside Settings, not a card inside it (user
 * request, 2026-12-17): a login needs the reader back every few weeks, and the sidebar counts what
 * needs them from every page (shell/navTasks).
 *
 * The page computes no money — every figure on it is one the server sent — and nothing secret passes
 * through it. It mounts fresh on every visit, so the roster and the household it reads for its targets
 * and its owners are always the current ones. Back from SnapTrade's portal (a full-page redirect to
 * this address), it asks the server what arrived, once, from the first render that commits.
 */
export default function ConnectionsPage() {
  const [overview, setOverview] = useState<ConnectionsOverviewOut | null>(null)
  const [spending, setSpending] = useState<SpendingFeedOverview | null>()
  const [accounts, setAccounts] = useState<AccountOut[]>([])
  const [people, setPeople] = useState<PersonOut[]>([])
  const [portfolioLists, setPortfolioLists] = useState<PortfolioLists | null>(null)
  const [portfolioDialog, setPortfolioDialog] = useState<PortfolioDialog | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [adding, setAdding] = useState(false)
  // Bumped by every overview read that lands: the Spending card reads itself again with the page.
  const [overviewReads, setOverviewReads] = useState(0)
  const seqRef = useRef(0)
  // An overview read is out that should have the Spending card read itself again too.
  const spendingOwed = useRef(false)
  // Each recording switch's last saved answer, and the last read that had started when it came.
  const recordSaved = useRef<Partial<Record<RecordingSetting, { through: number; value: boolean }>>>({})
  const addRef = useRef<HTMLButtonElement>(null)
  const reconciled = useRef(false)
  const toast = useToast()

  // A plain function over stable setters, called from the effect, Retry and every write (the house
  // idiom: a useCallback here trips preserve-manual-memoization). It RETURNS its promise, so a write
  // can wait for the figures it moved. The Spending card is read again with it, except when the card
  // itself asked (`readOverview(false)`): it has just read itself after its own write. A read that
  // owes the card a re-read keeps owing it until some overview read lands, even if a newer read
  // that does not owe one supersedes it.
  const readOverview = (withSpending: boolean): Promise<ConnectionsOverviewOut | null> => {
    const seq = ++seqRef.current
    if (withSpending) spendingOwed.current = true
    return Promise.all([fetchConnections(), fetchAccounts(), fetchHousehold(), readPortfolioLists()])
      .then(([read, roster, household, lists]) => {
        if (seq !== seqRef.current) return null
        // A read that started before a recording switch's save was answered may carry the old
        // setting: that switch's own saved answer wins over it, and only over its own key.
        const current = keepSavedSwitches(read, recordSaved.current, seq)
        setOverview(current)
        setAccounts(roster)
        setPeople(household.people)
        // A failed read of the lists keeps the last ones: they change only on Portfolio's own pages.
        if (lists !== null) setPortfolioLists(lists)
        setLoadError(null)
        if (spendingOwed.current) {
          spendingOwed.current = false
          setOverviewReads((count) => count + 1)
        }
        // The sidebar's count is this list's length (shell/navTasks): written from every overview, so
        // the mark beside the page and the notice on it are one answer.
        setSnapshot(CONNECTIONS_ATTENTION_SNAPSHOT, { count: current.attention.length })
        return current
      })
      .catch((err: unknown) => {
        if (seq === seqRef.current) setLoadError(describeError(err, 'the account connections'))
        return null
      })
  }
  const load = () => readOverview(true)
  const reload = () => load().then(() => undefined)
  const latestOverview = useLatest(overview)
  const linking = useLinking(load, () => latestOverview.current?.connections ?? [])
  const { reconcile, portalFailed } = linking
  const [searchParams, setSearchParams] = useSearchParams()
  const pending = usePendingSignIn()

  // A held sign-in that clears — saved, or discarded — changes the logins: read them again. The caret,
  // if it was in the region that just went, goes to Add a login.
  const wasPending = useRef(pending !== null)
  useEffect(() => {
    const was = wasPending.current
    wasPending.current = pending !== null
    if (!was || pending !== null) return
    void readOverview(true)
    const active = document.activeElement
    if (active === null || active === document.body) addRef.current?.focus()
    // `readOverview` is a plain function over stable setters (house idiom): the clearing is the trigger.
  }, [pending])

  useEffect(() => {
    void readOverview(true)
    // mount-only: a plain function over stable setters (house idiom)
  }, [])

  // Back from SnapTrade's portal (spec §11.3): the session flag is taken (and cleared) here, once the
  // page has committed, never while it renders. A render can be thrown away before it commits (the
  // routes share one Suspense, so a sibling that suspends discards the page's first render, and the
  // render that commits starts from nothing); a commit cannot. Taken during render, the flag went with
  // the discarded render and the return was never asked about. The ref outlives StrictMode's second
  // effect run and every later render (`reconcile` is a new function each time), so the flag is taken
  // and the server asked once; a reload finds the flag gone and asks nothing.
  //
  // The portal also says how the trip ended, in the address it sends the reader back to. That is read
  // here too, once, and dropped from the address, so a reload or Back says nothing twice. A sign-in
  // that failed is said and nothing is asked (nothing was linked). One that finished is asked about
  // with the connection the portal named, flag or no flag: a sign-in that took longer than the flag
  // lasts, or came back in another tab, still made its login.
  useEffect(() => {
    if (reconciled.current) return
    reconciled.current = true
    const returning = takeReturning()
    const answer = portalAnswer(searchParams)
    if (fromPortal(searchParams)) {
      const next = new URLSearchParams(searchParams)
      for (const key of PORTAL_PARAMS) next.delete(key)
      setSearchParams(next, { replace: true })
    }
    if (answer?.status === 'error') portalFailed(answer.code)
    else if (returning !== null) reconcile(returning, answer?.connection ?? null)
    else if (answer?.status === 'success') reconcile({ kind: 'add' }, answer.connection)
  }, [reconcile, portalFailed, searchParams, setSearchParams])

  // Returns its promise: the link dialog's own Read balances now waits for it before asking again.
  const readNow = (): Promise<void> => {
    if (syncing) return Promise.resolve()
    setSyncing(true)
    return syncConnections()
      .then(async (run) => {
        // Said once the overview after the run is in: it knows which failed logins now need the reader.
        const after = await load()
        const result = syncResult(run, after?.connections ?? overview?.connections ?? [])
        if (result.ok) toast.success(result.text)
        else toast.error(result.text)
      })
      .catch((err: unknown) => {
        toast.error(failureWords(err))
        // A read that failed or timed out may still have finished on the server: show what it has.
        void load()
      })
      .finally(() => setSyncing(false))
  }

  const openPortfolio = (external: ConnectionAccountOut, choice: PortfolioChoice) => {
    setPortfolioDialog(
      choice.mode === 'link'
        ? { id: external.id, mode: 'link', account: choice.account, link: external.portfolio, open: true }
        : { id: external.id, mode: 'unlink', account: null, link: external.portfolio, open: true },
    )
  }
  const closePortfolio = () => setPortfolioDialog((now) => (now === null ? now : { ...now, open: false }))
  const accountSaved = (saved: ConnectionAccountOut) => {
    setOverview((now) => (now === null ? now : withAccount(now, saved)))
    void load()
  }

  // /connections?portfolio={id} (spec §9.1): Positions' Review link lands on that account's link dialog.
  // Not judged until the overview is in; an id no eligible account has is dropped.
  const arriveOnPortfolio = useCallback(
    (value: string) => {
      if (overview === null) return false
      const id = Number(value)
      const external = overview.connections.flatMap((login) => login.accounts).find((entry) => entry.id === id)
      if (external === undefined || !external.portfolio_eligible) return
      setPortfolioDialog({
        id, mode: 'link', account: external.portfolio?.account ?? null, link: external.portfolio, open: true,
      })
    },
    [overview],
  )
  useArrivalValue('portfolio', arriveOnPortfolio)

  const providers = overview?.providers
  const nothingConfigured = providers !== undefined && !providers.plaid.configured && !providers.snaptrade.configured
  const missing = providers === undefined ? [] : [...providers.plaid.missing, ...providers.snaptrade.missing]
  const linkBusy = linking.linking !== null
  const loginsTable = (current: ConnectionsOverviewOut) => (
    <LoginsTable
      logins={current.connections}
      people={people}
      accounts={accounts}
      coverage={current.coverage}
      employerTicker={current.employer_ticker}
      busyLogin={typeof linking.linking === 'number' ? linking.linking : null}
      portfolioLabels={portfolioLabels}
      onReconnect={linking.reconnect}
      onAccountSaved={accountSaved}
      onPortfolio={openPortfolio}
      onChanged={reload}
    />
  )
  const logins = overview?.connections ?? []
  const portfolioLabels = portfolioLists?.accounts.map((account) => account.label) ?? []
  // The account a Portfolio dialog is on, and its login, as the overview has them now.
  const portfolioLogin =
    portfolioDialog === null ? undefined : logins.find((login) => login.accounts.some((entry) => entry.id === portfolioDialog.id))
  const portfolioExternal = portfolioLogin?.accounts.find((entry) => entry.id === portfolioDialog?.id)
  // Accounts no longer returned by their institution retain their last reading and controls below.
  const linked = logins.reduce((total, login) => total + login.accounts.filter((account) => !account.is_gone).length, 0)
  // A read or recording failure can also produce a notice. Use login status for this shortcut,
  // never infer an institution from the server's prose or a non-unique name.
  const reconnects = logins.filter((login) => login.status === 'needs_reconnect')
  const loginsTitle = (
    <div className="connections-heading">
      <h2 className="eyebrow" id="connections-logins-title">
        Logins
        <InfoHint text="Reads each linked account's balance once a day through Plaid (banks and cards) and SnapTrade (brokerages), and records the 1st's balances for you to review. Bank passwords go into the providers' own windows; the dashboard never sees them." />
      </h2>
      <span className="connections-count">{logins.length}</span>
      <span className="connections-linked">{linked} linked account{linked === 1 ? '' : 's'}</span>
    </div>
  )

  return (
    <div className="page connections-page refined-page" id="connections-top" tabIndex={-1}>
      <PageFrame
        title="Connections"
        // The page's actions sit in the title row, as every page's do. They need the overview (what is
        // set up, which logins exist), so they arrive with it.
        actions={
          overview !== null && !nothingConfigured ? (
            <>
              <BusyButton type="button" className="button button-primary" busy={syncing} onClick={() => void readNow()}>
                <RefreshCw size={15} aria-hidden="true" /> Read balances now
              </BusyButton>
              <BusyButton
                ref={addRef}
                type="button"
                className="button"
                aria-haspopup="dialog"
                busy={linking.linking === 'add'}
                // A held sign-in is saved or discarded first: a second sign-in would replace it.
                inert={(linkBusy && linking.linking !== 'add') || (pending !== null && linking.linking !== 'add')}
                onClick={() => setAdding(true)}
              >
                <Plus size={15} aria-hidden="true" /> Add a login
              </BusyButton>
              {providers?.snaptrade.configured && (
                <RowActions name="Connections" locked={linkBusy} busy={linking.linking === 'reconcile'}>
                  <BusyButton type="button" className="button" inert={linkBusy} onClick={() => linking.reconcile()}>
                    Check for new logins
                  </BusyButton>
                </RowActions>
              )}
            </>
          ) : undefined
        }
        subheader={
          overview !== null && !nothingConfigured ? (
            <ConnectionsSummary overview={overview} spending={spending} />
          ) : undefined
        }
        resource={{
          status: overview !== null ? 'ready' : loadError !== null ? 'error' : 'loading',
          error: loadError,
          retry: () => void load(),
        }}
        // The page's own shape: logins, how each account updates, spending, recording.
        skeleton={{
          tiles: 0,
          cards: [
            { span: 12, height: 300 },
            { span: 12, height: 420 },
            { span: 12, height: 260 },
            { span: 12, height: 170 },
          ],
        }}
      >
        {overview !== null && (
          <div className="card-grid">
            {/* What the sidebar's count is counting, said first and in words: Data health's own list. */}
            {overview.attention.length > 0 && (
              <section className="card span-12 connections-attention" aria-labelledby="connections-attention-title">
                <h2 className="eyebrow" id="connections-attention-title">
                  <CircleAlert size={17} aria-hidden="true" /> Needs attention
                </h2>
                <ul>
                  {overview.attention.map((sentence, index) => (
                    <li key={index}>{asSentence(sentence)}</li>
                  ))}
                </ul>
                {reconnects.length > 0 && (
                  <a
                    href={`#connection-login-${reconnects[0].id}`}
                    onClick={(event) => {
                      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
                      flashElement(document.getElementById(event.currentTarget.hash.slice(1)))
                    }}
                  >
                    {reconnects.length === 1 ? 'Find login' : 'Find first sign-in'} <ArrowDown size={14} aria-hidden="true" />
                  </a>
                )}
              </section>
            )}
            {nothingConfigured && (
              <section className="card span-12 connections-unset" id="setup" aria-labelledby="connections-setup-title">
                <h2 className="eyebrow" id="connections-setup-title">Not set up on this server</h2>
                <p className="settings-note">
                  Add these to the server’s environment and restart it:{' '}
                  {missing.map((name, index) => (
                    <span key={name}>
                      {index > 0 && ', '}
                      <code>{name}</code>
                    </span>
                  ))}
                  .
                </p>
              </section>
            )}
            {/* Logins made before a key was taken out of the server's settings are still the reader's:
                listed, under the card that says why nothing can read them now. */}
            {nothingConfigured && overview.connections.length > 0 && (
              <section className="card span-12" id="logins" aria-labelledby="connections-logins-title">
                {loginsTitle}
                {loginsTable(overview)}
              </section>
            )}
            {!nothingConfigured && (
              <>
                <section className="card span-12" id="logins" aria-labelledby="connections-logins-title">
                  {loginsTitle}
                  <FeedBanner
                    error={linking.scriptFailed === null ? null : "Plaid's sign-in window could not be loaded. Check the connection and try again."}
                    retry={linking.scriptFailed ?? undefined}
                    retryLabel="Retry opening Plaid"
                  />
                  <FeedBanner error={linking.portalNote} action={{ label: 'Dismiss', onAction: linking.dismissPortalNote }} />
                  {pending !== null && (
                    <PendingSignInNotice
                      pending={pending}
                      limit={overview.providers.plaid.items_limit}
                      onRetry={linking.retryPending}
                      onSaveAnother={linking.saveAnother}
                      onDiscard={(anchor) => void linking.discardPending(anchor)}
                    />
                  )}
                  {overview.connections.length === 0 ? (
                    <p className="empty-note">No logins yet. Add one to start reading balances.</p>
                  ) : (
                    loginsTable(overview)
                  )}
                </section>
                <CoverageTable overview={overview} accounts={accounts} onChanged={reload} />
                <SpendingCard
                  people={people}
                  onSummary={setSpending}
                  refreshKey={overviewReads}
                  // A card write can move what needs the reader (attention): the page's list and the
                  // sidebar's count follow. The card stays mounted, its disclosures as they were.
                  onChanged={() => void readOverview(false)}
                />
                <section className="card span-12" id="recording" tabIndex={-1} aria-labelledby="connections-recording-title">
                  <SectionHeading id="connections-recording-title" title="Recording" />
                  <div className="connections-schedules">
                    {RECORDING_SWITCHES.map((recording) => (
                      <RecordingSwitch
                        key={recording.setting}
                        setting={recording.setting}
                        day={recording.day}
                        value={overview[recording.setting]}
                        label={recording.label}
                        note={recording.note}
                        onSaved={(value) => {
                          recordSaved.current = { ...recordSaved.current, [recording.setting]: { through: seqRef.current, value } }
                          setOverview((current) => (current === null ? current : { ...current, [recording.setting]: value }))
                        }}
                      />
                    ))}
                  </div>
                  <RecentReads runs={overview.runs} />
                </section>
                <AddLoginDialog
                  open={adding}
                  providers={overview.providers}
                  logins={overview.connections}
                  people={people}
                  returnTo={addRef}
                  onClose={() => setAdding(false)}
                  onContinue={(choice, personId) => linking.addLogin(choice, personId)}
                />
              </>
            )}
            {portfolioDialog !== null && portfolioLogin !== undefined && portfolioExternal !== undefined && (
              portfolioDialog.mode === 'link' ? (
                <PortfolioLinkDialog
                  open={portfolioDialog.open}
                  external={portfolioExternal}
                  institution={portfolioLogin.institution_name}
                  labels={portfolioLabels}
                  keptBy={keptBy(logins, portfolioExternal.id)}
                  securities={portfolioLists?.securities ?? []}
                  account={portfolioDialog.account}
                  onRead={readNow}
                  onClose={closePortfolio}
                  onSaved={accountSaved}
                />
              ) : (
                portfolioDialog.link !== null && (
                  <UnlinkDialog
                    open={portfolioDialog.open}
                    external={portfolioExternal}
                    link={portfolioDialog.link}
                    onClose={closePortfolio}
                    onSaved={accountSaved}
                  />
                )
              )
            )}
            <p className="connections-links span-12">
              <Link to="/update">Open the Monthly update →</Link>
              <Link to="/guide#page-connections">How connections work →</Link>
            </p>
          </div>
        )}
      </PageFrame>
    </div>
  )
}
