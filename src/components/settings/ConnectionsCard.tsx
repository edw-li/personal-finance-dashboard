import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { describeError } from '../../api/client'
import {
  fetchConnections,
  syncConnections,
  type ConnectionAccountOut,
  type ConnectionsOverviewOut,
} from '../../api/connections'
import { fetchHousehold } from '../../api/household'
import { fetchAccounts } from '../../api/netWorth'
import type { AccountOut, PersonOut } from '../../types/api'
import InfoHint from '../InfoHint'
import RowActions from '../RowActions'
import BusyButton from '../feedback/BusyButton'
import { FeedBanner } from '../shell/Feed'
import { useToast } from '../ToastProvider'
import '../panels.css'
import { useLatest } from '../reorder/useLatest'
import AddLoginDialog from './connections/AddLoginDialog'
import CoverageTable from './connections/CoverageTable'
import LoginsTable from './connections/LoginsTable'
import { usePendingSignIn } from './connections/pendingSignIn'
import type { Returning } from './connections/returning'
import PendingSignInNotice from './connections/PendingSignInNotice'
import RecentReads from './connections/RecentReads'
import RecordingSwitch from './connections/RecordingSwitch'
import { useLinking } from './connections/useLinking'
import { failureWords, headSentence, syncResult } from './connections/words'
import './settings.css'
import SettingsGhost from './SettingsGhost'
import { SettingStatus } from './SettingsSummary'
import { WARM, warmSource } from './settingsPrefetch'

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

/**
 * Account connections (2026-12-17 spec §11): where logins at banks and brokerages are linked, each
 * external account is pointed at the dashboard account it fills, and every dashboard account's way of
 * updating is listed. The card computes no money — every figure on it is one the server sent — and
 * nothing secret passes through it. `returning` is the page's word that the reader has just come back
 * from SnapTrade's portal: the card then asks the server what arrived, once. `revision` is its word
 * that the roster or the household moved elsewhere on the page.
 */
export default function ConnectionsCard({
  returning = null,
  revision = 0,
}: {
  /** Back from SnapTrade's portal, and what for (returning.ts); null on an ordinary visit. */
  returning?: Returning | null
  /** The page's word that the roster or the household moved elsewhere on it (an account or a person
   *  added, a restore, an import): the card stays mounted while hidden, so it reads everything again. */
  revision?: number
}) {
  const [overview, setOverview] = useState<ConnectionsOverviewOut | null>(null)
  const [accounts, setAccounts] = useState<AccountOut[]>([])
  const [people, setPeople] = useState<PersonOut[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [adding, setAdding] = useState(false)
  const seqRef = useRef(0)
  // The recording switch's last saved answer, and the last read that had started when it came.
  const recordSaved = useRef<{ through: number; value: boolean } | null>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const reconciled = useRef(false)
  const toast = useToast()

  // A plain function over stable setters, called from the effect, Retry and every write (the house
  // idiom: a useCallback here trips preserve-manual-memoization). It RETURNS its promise, so a write
  // can wait for the figures it moved.
  const load = (initial = false): Promise<ConnectionsOverviewOut | null> => {
    const seq = ++seqRef.current
    const source = warmSource(initial)
    return Promise.all([
      source(WARM.connections, fetchConnections),
      source(WARM.accounts, fetchAccounts),
      source(WARM.household, fetchHousehold),
    ])
      .then(([read, roster, household]) => {
        if (seq !== seqRef.current) return null
        // A read that started before the recording switch's save was answered may carry the old
        // setting: the switch's own saved answer wins over it.
        const kept = recordSaved.current
        const current = kept !== null && seq <= kept.through ? { ...read, auto_record: kept.value } : read
        setOverview(current)
        setAccounts(roster)
        setPeople(household.people)
        setLoadError(null)
        return current
      })
      .catch((err: unknown) => {
        if (seq === seqRef.current) setLoadError(describeError(err, 'the account connections'))
        return null
      })
  }
  const reload = () => load().then(() => undefined)
  const latestOverview = useLatest(overview)
  const linking = useLinking(load, () => latestOverview.current?.connections ?? [])
  const { reconcile } = linking
  const pending = usePendingSignIn()

  // A held sign-in that clears — saved, or discarded — changes the logins: read them again. The caret,
  // if it was in the region that just went, goes to Add a login.
  const wasPending = useRef(pending !== null)
  useEffect(() => {
    const was = wasPending.current
    wasPending.current = pending !== null
    if (!was || pending !== null) return
    void load()
    const active = document.activeElement
    if (active === null || active === document.body) addRef.current?.focus()
    // `load` is a plain function over stable setters (house idiom): the clearing is the trigger.
  }, [pending])

  useEffect(() => {
    void load(true)
    // mount-only: a plain function over stable setters (house idiom)
  }, [])

  // The mount load is the first reading, so the revision it mounted with is not fetched twice
  // (BackupsCard's pattern); every later one is a change made elsewhere on the page.
  const readRevision = useRef(revision)
  useEffect(() => {
    if (revision === readRevision.current) return
    readRevision.current = revision
    void load()
    // `load` is a plain function over stable setters (house idiom): the revision is the trigger.
  }, [revision])

  // Back from SnapTrade's portal (spec §11.3): ask what arrived, once — the ref outlives StrictMode's
  // second effect run and every later render (`reconcile` is a new function each time).
  useEffect(() => {
    if (returning === null || reconciled.current) return
    reconciled.current = true
    reconcile(returning)
  }, [returning, reconcile])

  const readNow = () => {
    if (syncing) return
    setSyncing(true)
    syncConnections()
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

  const providers = overview?.providers
  const nothingConfigured = providers !== undefined && !providers.plaid.configured && !providers.snaptrade.configured
  const missing = providers === undefined ? [] : [...providers.plaid.missing, ...providers.snaptrade.missing]
  const attention = (overview?.connections ?? []).filter((login) => login.status !== 'active').length
  const counts = overview?.counts
  const linkBusy = linking.linking !== null
  const loginsTable = (current: ConnectionsOverviewOut) => (
    <LoginsTable
      logins={current.connections}
      people={people}
      accounts={accounts}
      coverage={current.coverage}
      busyLogin={typeof linking.linking === 'number' ? linking.linking : null}
      onReconnect={linking.reconnect}
      onAccountSaved={(saved) => {
        setOverview((now) => (now === null ? now : withAccount(now, saved)))
        void load()
      }}
      onChanged={reload}
    />
  )

  return (
    <section className="card span-12" id="connections" role="region" aria-label="Account connections">
      <SettingStatus
        target="?section=integrations#connections"
        title="Account connections"
        value={
          loadError ? 'Unavailable'
            : overview === null || counts === undefined ? 'Loading…'
            : nothingConfigured ? 'Not set up'
            : `${counts.synced + counts.estimated + counts.rule} of ${counts.accounts} automatic`
        }
        detail={
          overview === null || nothingConfigured ? undefined
            : attention > 0 ? `${attention} login${attention === 1 ? ' needs' : 's need'} you`
            : `${overview.connections.length} login${overview.connections.length === 1 ? '' : 's'}`
        }
        action={loadError ? 'Review connections' : nothingConfigured ? 'Set up connections' : 'Manage connections'}
        attention={!!loadError || attention > 0}
      />
      <h2 className="eyebrow">
        Account connections
        <InfoHint text="Reads each linked account's balance once a day through Plaid (banks and cards) and SnapTrade (brokerages), and records the 1st's balances for you to review. Bank passwords go into the providers' own windows; the dashboard never sees them." />
      </h2>
      <FeedBanner error={loadError} retry={() => void load()} retryLabel="Retry loading the account connections" />
      {overview === null && loadError === null && <SettingsGhost height={420} />}
      {overview !== null && nothingConfigured && (
        <div className="connections-unset">
          <p><strong>Not set up on this server.</strong></p>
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
          <p className="settings-note">
            <Link to="/guide#ref-account-connections">How account connections work →</Link>
          </p>
        </div>
      )}
      {/* Logins made before a key was taken out of the server's settings are still the reader's: listed,
          under the sentence that says why nothing can read them now. */}
      {overview !== null && nothingConfigured && overview.connections.length > 0 && loginsTable(overview)}
      {overview !== null && !nothingConfigured && (
        <>
          <div className="connections-head">
            <p className="connections-sentence">{headSentence(overview)}</p>
            <div className="settings-card-actions">
              <BusyButton type="button" className="button button-primary" busy={syncing} onClick={readNow}>
                Read balances now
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
                Add a login
              </BusyButton>
              {providers?.snaptrade.configured && (
                <RowActions name="Account connections" locked={linkBusy} busy={linking.linking === 'reconcile'}>
                  <BusyButton type="button" className="button" inert={linkBusy} onClick={() => linking.reconcile()}>
                    Check for new logins
                  </BusyButton>
                </RowActions>
              )}
            </div>
          </div>
          <FeedBanner
            error={linking.scriptFailed === null ? null : "Plaid's sign-in window could not be loaded. Check the connection and try again."}
            retry={linking.scriptFailed ?? undefined}
            retryLabel="Retry opening Plaid"
          />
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
          <CoverageTable overview={overview} accounts={accounts} onChanged={reload} />
          <RecordingSwitch
            autoRecord={overview.auto_record}
            onSaved={(autoRecord) => {
              recordSaved.current = { through: seqRef.current, value: autoRecord }
              setOverview((current) => (current === null ? current : { ...current, auto_record: autoRecord }))
            }}
          />
          <RecentReads runs={overview.runs} />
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
    </section>
  )
}
