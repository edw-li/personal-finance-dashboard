import { useEffect, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { DARK, LIGHT } from '../../theme/tokens'
import { getLocal, isSynced, setLocal, subscribe, subscribeSynced } from '../../prefs/prefsStore'
import InfoHint from '../InfoHint'
import { NAV_ITEMS } from '../navItems'
import Segmented from '../shell/Segmented'
import { LIGHT_QUERY, resolveTheme, useTheme, type Density, type ThemeChoice } from '../shell/ThemeProvider'
import { setChartDecals, useChartDecals } from '../useChartDecals'
import '../panels.css'
// settings.css owns .settings-field, so the card carries its own stylesheet rather than
// depending on SettingsPage happening to import it — the family's standing convention.
import './settings.css'

// Theme, density and the landing page (2026-09-03 shell spec §11, data-lifecycle spec §10).
// Browser-local FIRST and then the account: prefsStore paints from this browser and syncs at
// sign-in, and the note under the fields says which of the two the reader is looking at.
const THEMES: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
]

const DENSITIES: { value: Density; label: string }[] = [
  { value: 'comfortable', label: 'Comfortable' },
  { value: 'compact', label: 'Compact' },
]

const DECALS: { value: 'off' | 'on'; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'on', label: 'On' },
]

const SAMPLE = [
  ['Jun', 1370], ['Jul', 1840], ['Aug', 1430], ['Sep', 2260], ['Oct', 1710], ['Nov', 1769],
] as const

function watchSystemTheme(refresh: () => void) {
  const query = window.matchMedia?.(LIGHT_QUERY)
  query?.addEventListener?.('change', refresh)
  return () => query?.removeEventListener?.('change', refresh)
}

const systemTheme = () => resolveTheme('system')

export default function AppearanceCard() {
  const current = useTheme()
  const currentPatterns = useChartDecals()
  // Only override fields the user has tried. Other preferences can still arrive from sync.
  const [draft, setDraft] = useState<{ theme?: ThemeChoice; density?: Density; patterns?: boolean }>({})
  const theme = draft.theme ?? current.theme
  const density = draft.density ?? current.density
  const decals = draft.patterns ?? currentPatterns
  const system = useSyncExternalStore(watchSystemTheme, systemTheme)
  const resolved = theme === 'system' ? system : theme
  const palette = resolved === 'light' ? LIGHT : DARK
  const changed = theme !== current.theme || density !== current.density || decals !== currentPatterns
  const apply = () => {
    if (theme !== current.theme) current.setTheme(theme)
    if (density !== current.density) current.setDensity(density)
    if (decals !== currentPatterns) setChartDecals(decals)
    setDraft({})
  }
  const [landing, setLanding] = useState(() => getLocal('landing_page') ?? '/')
  const [synced, setSynced] = useState(isSynced)
  useEffect(() => subscribeSynced(setSynced), [])
  useEffect(() => subscribe('landing_page', setLanding), [])
  return (
    <section className="card span-12" id="appearance" role="region" aria-label="Appearance">
      <h2 className="eyebrow">
        Appearance
        <InfoHint text="Try theme, spacing and chart patterns on example data. Apply appearance updates the dashboard. System follows your device. The landing page saves independently." />
      </h2>
      <div className="appearance-layout">
        <div className="settings-fields">
          <div className="settings-field">
            <div>Theme<small>Dashboard colors</small></div>
            <Segmented
              variant="toggle"
              ariaLabel="Theme"
              options={THEMES}
              value={theme}
              onChange={value => setDraft({ ...draft, theme: value })}
            />
          </div>
          <div className="settings-field">
            <div>Density<small>Spacing between rows</small></div>
            <Segmented
              variant="toggle"
              ariaLabel="Density"
              options={DENSITIES}
              value={density}
              onChange={value => setDraft({ ...draft, density: value })}
            />
          </div>
          <div className="settings-field">
            <div>Chart patterns<small>Add texture to chart colors</small></div>
            <Segmented
              variant="toggle"
              ariaLabel="Chart patterns"
              options={DECALS}
              value={decals ? 'on' : 'off'}
              onChange={value => setDraft({ ...draft, patterns: value === 'on' })}
            />
          </div>
          <div className="settings-field">
            <div>
              <label htmlFor="landing-page">Landing page</label>
              <small id="landing-help">Changes immediately</small>
            </div>
            <select
              id="landing-page"
              aria-describedby="landing-help"
              className="field-input"
              value={landing}
              onChange={(e) => {
                setLanding(e.target.value)
                setLocal('landing_page', e.target.value)
              }}
            >
              {NAV_ITEMS.map((item) => (
                <option key={item.to} value={item.to}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <aside
          className="appearance-sample"
          aria-label="Appearance preview"
          data-preview-theme={resolved}
          data-density={density}
          data-patterns={decals}
          style={{
            '--sample-ink': palette.text, '--sample-muted': palette.muted, '--sample-bg': palette.surface,
            '--sample-inset': palette.surface2, '--sample-line': palette.border, '--sample-bar': palette.palette[0],
          } as CSSProperties}
        >
          <div className="sample-heading">
            <strong>Sample preview</strong>
            <span>Example data</span>
          </div>
          <div className="sample-card">
            <div className="sample-heading"><span>Spending</span><span>November</span></div>
            <b>$1,769.00</b>
            <div className="sample-bar" role="img" aria-label="Example monthly spending from June to November">
              {SAMPLE.map(([month, value]) => (
                <div key={month}><i style={{ height: value / 25 + '%' }} /><span>{month}</span></div>
              ))}
            </div>
          </div>
          <p aria-live="polite">{resolved === 'light' ? 'Light' : 'Dark'} · {density} · patterns {decals ? 'on' : 'off'}</p>
        </aside>
      </div>
      <div className="appearance-apply">
        <span className="settings-note" role="status">
          {changed ? 'Preview only. Apply to update the dashboard.' : 'The preview matches your current appearance.'}
        </span>
        <button type="button" className="button" disabled={!changed} onClick={() => setDraft({})}>Reset</button>
        <button type="button" className="button button-primary" disabled={!changed} onClick={apply}>Apply appearance</button>
      </div>
      <p className="settings-note">
        {synced
          ? 'Synced to your account.'
          : 'Remembered in this browser and synced to your account once signed in.'}
      </p>
    </section>
  )
}
