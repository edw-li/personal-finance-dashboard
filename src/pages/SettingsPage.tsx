import { LocalSectionNav, LocalSectionPanel, useLocalSections } from '../components/shell/LocalSections'
import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { changePassword } from '../api/auth'
import { ApiError, describeError } from '../api/client'
import { importXlsx } from '../api/importer'
import { fetchAppSettings } from '../api/settings'
import InfoHint from '../components/InfoHint'
import { useConfirm } from '../components/feedback/confirm'
import { useLatest } from '../components/reorder/useLatest'
import { SaveButton } from '../components/feedback/SaveButton'
import BusyButton from '../components/feedback/BusyButton'
import { SaveStatus } from '../components/feedback/SaveStatus'
import { useSaveState } from '../components/feedback/useSaveState'
import AccountsCard from '../components/settings/AccountsCard'
import PortfolioAccountsCard from '../components/settings/PortfolioAccountsCard'
import ActivityCard from '../components/settings/ActivityCard'
import AppearanceCard from '../components/settings/AppearanceCard'
import AssistantCard from '../components/settings/AssistantCard'
import BackupsCard from '../components/settings/BackupsCard'
import CalendarFeedCard from '../components/settings/CalendarFeedCard'
import CategoriesCard from '../components/settings/CategoriesCard'
import ConnectionsCard from '../components/settings/ConnectionsCard'
import { takeReturning } from '../components/settings/connections/returning'
import HealthCard from '../components/settings/HealthCard'
import HouseholdCard from '../components/settings/HouseholdCard'
import ImportReportView from '../components/settings/ImportReportView'
import LimitsCard from '../components/settings/LimitsCard'
import PlanAssumptionsCard from '../components/settings/PlanAssumptionsCard'
import PriceRefreshCard from '../components/settings/PriceRefreshCard'
import RestoreCard from '../components/settings/RestoreCard'
import { restoreHref, restorePointLabel } from '../components/settings/restorePoints'
import SystemCard from '../components/settings/SystemCard'
import { prefetchSection, type SettingsSection } from '../components/settings/settingsPrefetch'
import { FeedBanner } from '../components/shell/Feed'
import PageFrame from '../components/shell/PageFrame'
import { useToast } from '../components/ToastProvider'
import type { ImportReport, PersonOut } from '../types/api'
import '../components/panels.css'
import '../theme/refined.css'
// The settings family sheet, not only the component's: this page renders .settings-note
// itself, under half its controls.
import '../components/settings/settings.css'
import { SettingsSummary } from '../components/settings/SettingsSummary'
import './SettingsPage.css'

const PAGE_SECTIONS = [{"id":"household","label":"Household"},{"id":"planning","label":"Planning"},{"id":"account","label":"Account"},{"id":"integrations","label":"Integrations"},{"id":"data","label":"Data"}] as const

const SETTINGS_TARGETS: Record<SettingsSection, [id: string, label: string][]> = {
  household: [
    ['household', 'People'], ['portfolio-accounts', 'Portfolio accounts'],
    ['categories', 'Spending categories'], ['accounts', 'Accounts'],
  ],
  planning: [['limits', 'Contribution limits'], ['plan-assumptions', 'Plan assumptions']],
  account: [['appearance', 'Appearance'], ['password', 'Password']],
  integrations: [
    ['connections', 'Account connections'], ['price-refresh', 'Price refresh'], ['assistant', 'Assistant'],
    ['calendar', 'Calendar feed'],
  ],
  data: [
    ['health', 'Data health'], ['activity', 'Activity'], ['backups', 'Backups'],
    ['system', 'System'], ['import', 'Import workbook'], ['restore', 'Restore'],
  ],
}

export default function SettingsPage() {
  const views = useLocalSections(PAGE_SECTIONS, 'household', {
    resolveLegacy: ({ hash, searchParams }) => {
      if (searchParams.has('restore')) return { section: 'data', targetId: 'restore' }
      const targetId = hash.slice(1)
      if (!targetId) return null
      const owner = PAGE_SECTIONS.find(({ id }) =>
        targetId === `sec-${id}` || SETTINGS_TARGETS[id].some(([target]) => target === targetId),
      )
      return { section: owner?.id ?? 'household', targetId }
    },
  })
  // Load state (the house recipe: plain function, inline chain, seqRef).
  const [loading, setLoading] = useState(true)
  // A FIRST load that failed must not also offer a form seeded with blanks — it would
  // read as "these are your settings" and offer to save them (PortfolioPage's rule).
  const [loadedOnce, setLoadedOnce] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Password form state — three boxes that never survive a successful submit.
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [currentPw, setCurrentPw] = useState('')
  const [newPw, setNewPw] = useState('')
  const [confirmPw, setConfirmPw] = useState('')
  const [pwError, setPwError] = useState<string | null>(null)
  const pwState = useSaveState({ dirty: currentPw !== '' || newPw !== '' || confirmPw !== '' })
  // Import card — the chosen File, the last report ABOUT that file, one busy flag for both
  // requests (dry run and apply are the same upload with the flag flipped).
  const [file, setFile] = useState<File | null>(null)
  const [report, setReport] = useState<ImportReport | null>(null)
  const [importBusy, setImportBusy] = useState<'dry' | 'apply' | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  // Lifted out of HouseholdCard so the Accounts card's owner select is never a render
  // behind it: a partner added above must be selectable below without a reload. The page
  // does no household fetching of its own — this is a relay, not a second source of truth.
  const [people, setPeople] = useState<PersonOut[]>([])
  const seqRef = useRef(0)
  const toast = useToast()
  const ask = useConfirm()
  const latestImport = useLatest({ file, report })
  const navigate = useNavigate()
  // Bumped whenever an apply may have written a restore point (2026-09-23 spec §B3): the Backups
  // and Restore cards each hold their own reading of the volume, and both are stale the moment an
  // import or a restore writes one. The cards re-read on every change.
  const [storedRevision, setStoredRevision] = useState(0)
  // Bumped whenever the roster or the household may have moved: Account connections stays mounted
  // while hidden and reads both for its targets and owners, so it reads again on every change. An
  // import or a restore moves them too.
  const [rosterRevision, setRosterRevision] = useState(0)
  const rosterMoved = () => setRosterRevision((revision) => revision + 1)
  const storedChanged = () => {
    setStoredRevision((revision) => revision + 1)
    rosterMoved()
  }
  // HouseholdCard reports every read, its first included; only a later one is a change.
  const peopleSeen = useRef(false)
  const peopleChanged = (next: PersonOut[]) => {
    setPeople(next)
    if (peopleSeen.current) rosterMoved()
    peopleSeen.current = true
  }
  // Back from SnapTrade's portal (2026-12-17 account connections spec §11.3): the session flag is taken
  // (and cleared) as the page mounts, so the card mounts already knowing. React keeps the first call's
  // answer when StrictMode runs an initializer twice, and the second finds the flag gone. The page then
  // turns to Integrations › Account connections, once.
  const [returning] = useState(takeReturning)
  const landedRef = useRef(false)
  useEffect(() => {
    if (returning === null || landedRef.current) return
    landedRef.current = true
    navigate('/settings?section=integrations#connections', { replace: true })
  }, [returning, navigate])

  // Warm a task's data on tab hover or focus (2026-09-13 spec §9), so the click lands on filled
  // cards. Delegated NATIVE listeners on the page root, not props on the tabs: the strip is the
  // shell's (LocalSectionNav has no hover hooks) and this page edits no shell file. Once per
  // section per mount, never for the section on screen or one already visited — its cards have
  // fetched, and a primed result must never outlive a save (settingsPrefetch.ts).
  const pageRef = useRef<HTMLDivElement>(null)
  const primedRef = useRef(new Set<SettingsSection>())
  const visitedRef = useRef(new Set<SettingsSection>())
  useEffect(() => {
    visitedRef.current.add(views.section)
  }, [views.section])
  useEffect(() => {
    const root = pageRef.current
    if (root === null) return
    const onIntent = (event: Event) => {
      const tab = event.target instanceof Element ? event.target.closest<HTMLElement>('[role="tab"]') : null
      if (tab === null) return
      // LocalSectionNav's tab ids end in `-tab-<section>` (useLocalSections.tabId).
      const section = PAGE_SECTIONS.find((item) => tab.id.endsWith(`-tab-${item.id}`))?.id
      if (section === undefined || visitedRef.current.has(section) || primedRef.current.has(section)) return
      primedRef.current.add(section)
      // The visited set travels too: a key a visited section can WRITE is not primed at all
      // (settingsPrefetch.ts's WRITERS), so a hover can never park a body an edit has since moved.
      prefetchSection(section, visitedRef.current)
    }
    root.addEventListener('pointerover', onIntent)
    root.addEventListener('focusin', onIntent)
    return () => {
      root.removeEventListener('pointerover', onIntent)
      root.removeEventListener('focusin', onIntent)
    }
  }, [])

  // ~15 setters: the load chain stays a PLAIN function called from the mount effect and
  // Retry — a useCallback here trips preserve-manual-memoization (Plan 3 wall).
  const load = () => {
    const seq = ++seqRef.current
    fetchAppSettings()
      .then(() => {
        if (seq !== seqRef.current) return
        // The page reads /settings for ONE reason now: it is the gate. A GET that failed means
        // the API is unreachable, and cards that could only fail are not worth offering. The
        // three boxes moved to PlanAssumptionsCard, which reads it for itself.
        setError(null)
        setLoadedOnce(true)
      })
      .catch((err: unknown) => {
        if (seq !== seqRef.current) return
        setError(describeError(err, 'settings'))
      })
      .finally(() => {
        if (seq === seqRef.current) setLoading(false)
      })
  }

  useEffect(() => {
    load()
    // mount-only: a plain function over stable setters (house idiom)
  }, [])

  // The one reload door, shared by the two surfaces that can offer it: the plain banner
  // when the first load failed, and the frame's stale line if cards are already up.
  const retryLoad = () => {
    setLoading(true)
    // Cleared WITH the request, the house recipe: left standing, the banner would sit there
    // through the whole retry with nothing to say the page is trying again. Dropping it
    // returns the frame to its skeleton, which is the in-flight cue.
    setError(null)
    load()
  }

  // Anchored arrival from the palette (/settings#limits, 2026-09-03 spec §9): scroll the
  // card into view and light it for a moment, because a page of ten cards gives no other
  // sign that the jump landed. Gated on `loading` because the cards only exist once the
  // first load has resolved — the browser's own hash handling ran long before that and
  // found nothing. The class is applied imperatively rather than through state: it is
  // pure decoration on a card this page does not otherwise re-render.
  const { hash } = useLocation()
  // Keep each form mounted so changing the service retains drafts and one-time feed links.
  const integration = hash === '#sec-integrations' ? undefined
    : SETTINGS_TARGETS.integrations.find(([id]) => hash === '#' + id)?.[0] ?? SETTINGS_TARGETS.integrations[0][0]
  useEffect(() => {
    if (!hash || loading) return
    const el = document.getElementById(hash.slice(1))
    if (!el) return
    // Optional-call, like HoldingDetailPanel: jsdom has no scrollIntoView.
    const land = () => el.scrollIntoView?.({ block: 'start' })
    land()
    // Section bands take the scroll and NOT the ring (spec §3.2): they are not cards, and an
    // outline round a heading rings nothing the reader asked for. The two `classList.remove`
    // calls below stay unconditional — taking off a class that was never added is a no-op.
    if (!hash.startsWith('#sec-')) el.classList.add('is-highlighted')
    // Landing once is not enough. Every card on this page owns its own fetch and GROWS as it
    // arrives, so the cards ABOVE the anchor push it down after the jump has happened: the
    // browser smoke measured #calendar going from 585px to 1898px — a full viewport below the
    // fold — 400 ms after arriving, leaving the user staring at some other card. Re-assert
    // the scroll on every layout change, and let go with the ring: the arrival is live for
    // exactly as long as it is being shown, and a shift after that is the user's own.
    // Guarded like the scrollIntoView call above, and for the same reason: jsdom ships no
    // ResizeObserver, so an unguarded `new` turns any test that renders this page under a
    // hash into a crash unless it remembers the stub. Without the API the arrival still
    // lands and still rings — it just does not chase the cards growing above it.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(land)
    observer?.observe(document.body)
    const timer = setTimeout(() => {
      observer?.disconnect()
      el.classList.remove('is-highlighted')
    }, 1200)
    // The class is ours to take back, not only the timer: a re-run (or an unmount) before
    // the timeout fires would otherwise cancel the one thing that removes it and leave the
    // card ringed for good — which is what stripping an arrival param used to cause, since
    // the strip re-rendered this page with a hash-less location.
    return () => {
      observer?.disconnect()
      clearTimeout(timer)
      el.classList.remove('is-highlighted')
    }
  }, [hash, loading])

  const editPassword = (setBox: (value: string) => void) => (value: string) => {
    setBox(value)
    setPwError(null)
    pwState.clearError()
  }

  const submitPassword = () => {
    if (newPw !== confirmPw) {
      // Nothing the server can answer: it never sees the confirmation box.
      setPwError('New passwords do not match.')
      return
    }
    setPwError(null)
    void pwState.run(async () => {
      await changePassword(currentPw, newPw)
      setCurrentPw('')
      setNewPw('')
      setConfirmPw('')
    })
  }

  const pickFile = (chosen: File | null) => {
    setFile(chosen)
    // A report describes exactly ONE workbook. Left on screen it would be the previous
    // file's diff, arming Apply for a file nobody has parsed.
    setReport(null)
    setImportError(null)
  }

  const reportHasErrors =
    report !== null && Object.values(report.sheets).some((s) => s.errors.length > 0)
  // Apply is armed only by a clean DRY-RUN of the currently chosen file (a fresh pick
  // clears `report`; an applied report re-arms nothing — dry-run again to re-apply).
  const canApply =
    file !== null && report !== null && report.dry_run && !reportHasErrors && importBusy === null

  const runImport = (dryRun: boolean) => {
    if (file === null) return
    setImportBusy(dryRun ? 'dry' : 'apply')
    setImportError(null)
    // No seq guard on this chain, unlike the load: the file input and BOTH buttons are the
    // card's only doors and all three are disabled while `importBusy` is set, so a second
    // upload cannot start behind the first one (TaxesPage's `creating` posture).
    importXlsx(file, dryRun)
      .then((r) => {
        setReport(r)
        setImportError(null)
        // The way back, said at the moment it exists (2026-09-23 spec §B3): the apply saved a
        // restore point first, and Roll back… SELECTS it in the Restore card — the reader still
        // dry-runs and confirms it there, so nothing is written by the click. Not "Undo": the
        // app's other Undo toasts reverse at once (lane B1 review, M8).
        const point = r.restore_point ?? null
        if (r.applied && point !== null) {
          toast.success(
            `Workbook imported. The data it replaced is saved as a restore point (${restorePointLabel(point)}).`,
            { action: { label: 'Roll back…', onAction: () => navigate(restoreHref(point)) } },
          )
        }
      })
      .catch((err: unknown) => {
        // Verbatim: the router's 413 names the 15 MB limit and its 400 names the file type,
        // and the client's own timeout/network messages are already user-worthy.
        setImportError(
          err instanceof ApiError ? err.message : 'Import failed — is the server reachable?',
        )
        // A failed APPLY may still have WRITTEN — the import is not one transaction, and a
        // request that died mid-flight (or timed out) leaves a database nobody has parsed.
        // The standing dry-run diff describes the database as it was BEFORE that, so it
        // must not be left arming Apply; dry-run again to see where things actually stand.
        // A failed dry run wrote nothing, so the report before it is still true and stays.
        if (!dryRun) setReport(null)
      })
      .finally(() => {
        setImportBusy(null)
        // An apply saves a restore point before its first write — even one that then fails.
        if (!dryRun) storedChanged()
      })
  }

  const applyImport = async (anchor: HTMLElement) => {
    if (!canApply) return
    const chosen = file
    const checked = report
    const accepted = await ask({
      anchor,
      title: 'Apply this workbook to the live database?',
      // The import routes the three deductions & credits keys to each sheet-covered year's Single
      // figures, sheet wins (2026-12-07 filing-status spec §13), so the warning names them. The
      // brackets it writes are Single's too — it never touches a married table — so "Single"
      // qualifies both.
      body: 'Sheet values overwrite imported rows — taxes inputs, and the Single brackets and deductions & credits, you edited in the UI for sheet-covered years WILL be reset to the sheet. Comp reviews and paycheck profiles you already have are never overwritten (the report lists any differences). A restore point of your current data is saved first — you can roll back from Settings › Data › Restore.',
      confirmLabel: 'Apply workbook',
    })
    if (!accepted || latestImport.current.file !== chosen || latestImport.current.report !== checked) return
    runImport(false)
  }

  return (
    <div className="page settings-page refined-page" ref={pageRef}>
      <PageFrame
        title="Settings"
        sections={<LocalSectionNav state={views} label="Settings views" />}
        resource={{
          // Ready as soon as the first load SETTLES, either way: the Appearance card below
          // owns no request, so a settings GET that failed must not blank the page.
          status: loadedOnce || error !== null ? 'ready' : 'loading',
          // The frame's line reads "Showing earlier data" — true only when there IS data
          // behind it. A first failure has none, and is bannered below instead.
          error: loadedOnce ? error : null,
          busy: loading && loadedOnce,
          retry: retryLoad,
        }}
        // The page's own shape: the Household section's four cards at their loaded heights, measured
        // at 1440 in Edge on production data (2026-12-09, manage tabs redesign): Household 338.5
        // beside Portfolio accounts 524.4 (the row stands at the taller), then Spending categories
        // and Accounts, 568.6 each (both tables capped) — each less the 60.2 a PageSkeleton card
        // draws around its body. The cards' own ghosts stand at the same heights, so the gate GET
        // resolving swaps like for like instead of jumping.
        skeleton={{
          tiles: 0,
          cards: [
            { span: 4, height: 278 },
            { span: 8, height: 464 },
            { span: 12, height: 508 },
            { span: 12, height: 508 },
          ],
        }}
      >
        {/* The first-load failure, in the seat the page header's banner used to hold: the
            frame is ready (the Appearance card needs no network), so the message and its
            retry ride a plain alert above the grid rather than a staleness line. */}
        <FeedBanner
          error={loadedOnce ? null : error}
          retry={retryLoad}
          retryLabel="Retry loading settings"
        />
        {loadedOnce && views.section !== 'integrations' && (
          <nav className="settings-jumps" aria-label="Jump to settings">
            <span>Jump to</span>
            {SETTINGS_TARGETS[views.section].map(([id, label]) => (
              <Link key={id} to={`?section=${views.section}#${id}`} preventScrollReset
                aria-current={hash === `#${id}` ? 'location' : undefined}>
                {label}
              </Link>
            ))}
          </nav>
        )}
        <div className="card-grid">
<LocalSectionPanel state={views} section="household" className="span-12 card-grid">
{loadedOnce && <><h2 className="settings-section visually-hidden" id="sec-household">Household</h2>
<HouseholdCard onPeopleChange={peopleChanged} />
<PortfolioAccountsCard people={people} />
<CategoriesCard />
<AccountsCard people={people} onRosterChange={rosterMoved} /></>}
</LocalSectionPanel>
<LocalSectionPanel state={views} section="planning" className="span-12 card-grid">
{loadedOnce && <><h2 className="settings-section visually-hidden" id="sec-planning">Planning</h2>
<div className="settings-planning span-12">
  <LimitsCard />
  <PlanAssumptionsCard />
</div></>}
</LocalSectionPanel>
<LocalSectionPanel state={views} section="account" className="span-12 card-grid">
<h2 className="settings-section visually-hidden" id="sec-account">Account</h2>
<AppearanceCard />
{loadedOnce && <section className="card span-12" id="password">
                <div className="password-header">
                  <div>
                    <h2 className="eyebrow">
                      Password
                      <InfoHint text="Changes your login password and signs out every other device. This device stays signed in." />
                    </h2>
                    <p className="settings-note">Update your sign-in credentials.</p>
                  </div>
                  <button type="button" className="button" aria-expanded={passwordOpen}
                    aria-controls="password-fields" disabled={pwState.status === 'saving'}
                    onClick={() => setPasswordOpen(!passwordOpen)}>
                    {passwordOpen ? 'Hide form' : 'Change password'}
                  </button>
                </div>
                <form
                  id="password-fields" hidden={!passwordOpen}
                  className="settings-form"
                  onSubmit={(e) => {
                    e.preventDefault()
                    submitPassword()
                  }}
                >
                  <label>
                    Current password
                    <input
                      className="field-input"
                      type="password"
                      autoComplete="current-password"
                      value={currentPw}
                      readOnly={pwState.status === 'saving'}
                      onChange={(e) => editPassword(setCurrentPw)(e.target.value)}
                    />
                  </label>
                  <label>
                    New password
                    <input
                      className="field-input"
                      type="password"
                      autoComplete="new-password"
                      value={newPw}
                      readOnly={pwState.status === 'saving'}
                      onChange={(e) => editPassword(setNewPw)(e.target.value)}
                    />
                  </label>
                  <label>
                    Confirm new password
                    <input
                      className="field-input"
                      type="password"
                      autoComplete="new-password"
                      value={confirmPw}
                      readOnly={pwState.status === 'saving'}
                      onChange={(e) => editPassword(setConfirmPw)(e.target.value)}
                    />
                  </label>
                  <div className="settings-actions">
                    <SaveButton type="submit" className="button button-primary" state={pwState}>Change password</SaveButton>
                    {pwError ? <span role="alert" className="save-status save-status-error">{pwError}</span> : <SaveStatus state={pwState} />}
                  </div>
                </form>
              </section>}
</LocalSectionPanel>
<LocalSectionPanel state={views} section="integrations" className="span-12 card-grid">
{loadedOnce && <><h2 className="settings-section visually-hidden" id="sec-integrations">Integrations</h2>
<SettingsSummary label="Integration status" activeId={integration}>
  <div className="span-12" hidden={integration !== 'connections'}><ConnectionsCard returning={returning} revision={rosterRevision} /></div>
  <div className="span-12" hidden={integration !== 'price-refresh'}><PriceRefreshCard /></div>
  <div className="span-12" hidden={integration !== 'assistant'}><AssistantCard /></div>
  <div className="span-12" hidden={integration !== 'calendar'}><CalendarFeedCard /></div>
  {integration && <div className="integration-actions span-12">
    {integration === 'price-refresh' ? <Link to="/portfolio?section=holdings">Review holdings →</Link>
      : integration === 'connections' ? <Link to="/update">Open the Monthly update →</Link>
      : <span className="settings-note">Select a service above to switch settings.</span>}
    <Link to="?section=integrations#sec-integrations" preventScrollReset>Hide details ↑</Link>
  </div>}
</SettingsSummary></>}
</LocalSectionPanel>
<LocalSectionPanel state={views} section="data" className="span-12 card-grid">
{loadedOnce && <><h2 className="settings-section visually-hidden" id="sec-data">Data</h2>
<SettingsSummary label="Data status">
  <div className="settings-health-pair span-12">
    <HealthCard />
    <ActivityCard />
  </div>
  <BackupsCard revision={storedRevision} />
  <SystemCard />
</SettingsSummary>
<div className="settings-recovery span-12">
  <h2 className="eyebrow">Import and recovery</h2>
  <p className="settings-note">Preview the affected records before confirming an import or restore.</p>
</div>
<section className="card span-12" id="import">
                <h2 className="eyebrow">
                  Import workbook
                  <InfoHint text="Dry run shows the diff without writing. Apply overwrites sheet-owned rows — dividends are never touched; taxes inputs, and the Single brackets and deductions & credits, of sheet-covered years reset to the sheet. Comp reviews and paycheck profiles you already have are never overwritten." />
                </h2>
                <div className="settings-form">
                  <label>
                    Workbook (.xlsx)
                    {/* Uncontrolled by design — a file input's value belongs to the browser;
                        `file` state is what the change event handed us. */}
                    <input
                      className="field-input"
                      type="file"
                      accept=".xlsx"
                      disabled={importBusy !== null}
                      onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
                    />
                  </label>
                  <p className="settings-note">
                    Dry run parses the workbook and shows what would change — nothing is
                    written. Applying overwrites imported rows: taxes inputs, and the Single
                    brackets and deductions & credits, edited here for sheet-covered years are
                    reset to the sheet. Comp reviews and paycheck profiles you already have are
                    never overwritten — the report lists any differences.
                  </p>
                  <div className="settings-actions">
                    <BusyButton
                      type="button"
                      className="button"
                      inert={file === null || importBusy === 'apply'}
                      busy={importBusy === 'dry'}
                      onClick={() => runImport(true)}
                    >
                      Dry run
                    </BusyButton>
                    <BusyButton
                      type="button"
                      className="button button-primary"
                      inert={!canApply}
                      busy={importBusy === 'apply'}
                      onClick={(event) => void applyImport(event.currentTarget)}
                    >
                      Apply import
                    </BusyButton>
                  </div>
                </div>
                {importError && (
                  <>
                    <FeedBanner error={importError} />
                    {/* Said under EVERY import failure, because the likeliest cause does not
                        look like itself: a File is a lazy handle on a disk offset, and saving
                        the workbook again from Excel invalidates it — the browser then fails to
                        read the bytes at upload time and the message that surfaces is a
                        network-looking one. Re-picking the file is the whole fix. */}
                    <p className="settings-note">
                      If you changed the workbook after choosing it, pick the file again.
                    </p>
                  </>
                )}
                {report && <ImportReportView report={report} />}
                {report?.applied && (
                  // Not a live region of its own: the report's own header announces (role=status)
                  // at the same moment, and two regions would read the news twice.
                  <p className="settings-note">
                    Other pages load the new data on their next visit.
                  </p>
                )}
              </section>
<RestoreCard revision={storedRevision} onStoredChanged={storedChanged} />
</>}
</LocalSectionPanel>
</div>
      </PageFrame>
    </div>
  )
}
