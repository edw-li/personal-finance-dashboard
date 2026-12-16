import { SettingStatus } from './SettingsSummary'
import { useEffect, useRef, useState } from 'react'
import { ApiError, describeError } from '../../api/client'
import {
  fetchAssistantModels,
  fetchAssistantSettings,
  putAssistantSettings,
} from '../../api/assistant'
import type { AssistantModelsOut, AssistantSettingsOut } from '../../types/api'
import InfoHint from '../InfoHint'
import { useConfirm } from '../feedback/confirm'
import BusyButton from '../feedback/BusyButton'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import { useSaveState } from '../feedback/useSaveState'
import { FeedBanner } from '../shell/Feed'
import '../panels.css'
import './settings.css'
import SettingsGhost from './SettingsGhost'
import { WARM, warmSource } from './settingsPrefetch'

function message(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback
}

// Registry keys ship here too so the select works before any models GET succeeds; the
// backend registry stays the source of truth for labels once loaded. A deliberate twin of
// AssistantDrawer's MODEL_LABELS — importing it would pull the whole drawer (and its
// echarts-free but sizeable markdown renderer) into the settings chunk for four strings.
const MODEL_OPTIONS: { key: string; label: string }[] = [
  { key: 'kimi-k3', label: 'Kimi K3' },
  { key: 'deepseek-v4-pro-0813', label: 'DeepSeek V4 Pro' },
  { key: 'nemotron-3-ultra-550b', label: 'Nemotron 3 Ultra 550B' },
  { key: 'nemotron-3.5-lightning', label: 'Nemotron 3.5 Lightning' },
]

/**
 * The Settings Assistant card (2026-09-01 spec §10): the key's two sources with the
 * override→env precedence made visible, the default model, and a live key probe. The
 * key VALUE never round-trips — "configured" is a UI state driven by {configured,
 * source}, and the input is write-only.
 */
export default function AssistantCard() {
  const [settings, setSettings] = useState<AssistantSettingsOut | null>(null)
  // Two slots, because they have two different answers (2026-09-05 motion spec §9): a load
  // failure is fixed by asking again; a refused save or a typo is not.
  const [loadError, setLoadError] = useState<string | null>(null)
  const [keyBox, setKeyBox] = useState('')
  const [modelBox, setModelBox] = useState('kimi-k3')
  const saveState = useSaveState({ dirty: keyBox.trim() !== '' || (settings !== null && modelBox !== settings.default_model) })
  const removeState = useSaveState({ dirty: false })
  const busy = saveState.status === 'saving' || removeState.status === 'saving'
  const [probe, setProbe] = useState<AssistantModelsOut | null>(null)
  const [probing, setProbing] = useState(false)
  const [probeError, setProbeError] = useState<string | null>(null)
  const seqRef = useRef(0)
  const saveRef = useRef<HTMLButtonElement>(null)
  const ask = useConfirm()

  // What a payload seeds, applied from the two WRITE echoes. The load chain below spells
  // the same three setters out instead of calling this: a component-scope helper would make
  // `load` reactive and owe the mount effect a dependency (SettingsPage's boxesFor rule) —
  // and the only ways to pay that are a useCallback this setter-heavy card trips
  // preserve-manual-memoization on, or a dependency that refetches on every render.
  const adopt = (payload: AssistantSettingsOut) => {
    setSettings(payload)
    setProbeError(null)
    setModelBox(payload.default_model)
    setKeyBox('') // the box is write-only; the masked state is the placeholder's job
  }

  // A plain function over stable setters, called from the effect and from Retry — a
  // useCallback here would trip preserve-manual-memoization (SettingsPage's wall).
  const load = (initial = false) => {
    const seq = ++seqRef.current
    warmSource(initial)(WARM.assistant, fetchAssistantSettings)
      .then((payload) => {
        if (seq !== seqRef.current) return
        // `adopt`'s three setters, inlined (see above).
        setSettings(payload)
        setModelBox(payload.default_model)
        setKeyBox('')
        setLoadError(null)
      })
      .catch((err: unknown) => {
        if (seq !== seqRef.current) return
        setLoadError(describeError(err, 'the assistant settings'))
      })
  }

  useEffect(() => {
    load(true)
    // mount-only: a plain function over stable setters (house idiom)
  }, [])

  const save = () => {
    if (settings === null) return
    const body: { api_key?: string; default_model?: string } = {}
    if (keyBox.trim() !== '') body.api_key = keyBox.trim()
    if (modelBox !== settings.default_model) body.default_model = modelBox
    if (Object.keys(body).length === 0) return
    void saveState.run(async () => {
      adopt(await putAssistantSettings(body))
      setProbe(null)
    })
  }

  const removeOverride = async (anchor: HTMLElement) => {
    if (!await ask({
      anchor,
      title: 'Remove the saved assistant key?',
      body: "The saved key is removed permanently. The assistant falls back to the server's environment key if one is configured — this can't be undone.",
      confirmLabel: 'Remove key',
    })) return
    await removeState.run(async () => {
      adopt(await putAssistantSettings({ api_key: null }))
      setProbe(null)
      saveRef.current?.focus()
    })
  }

  const testKey = () => {
    setProbing(true)
    setProbeError(null)
    fetchAssistantModels(true)
      .then(setProbe)
      .catch((err: unknown) => setProbeError(message(err, 'Probe failed.')))
      .finally(() => setProbing(false))
  }

  const key = settings?.key ?? null

  return (
    <section className="card span-12" id="assistant" role="region" aria-label="Assistant">
      <SettingStatus target="?section=integrations#assistant" title="Assistant"
        value={loadError ? 'Unavailable' : !key ? 'Loading…' : !key.configured ? 'No key'
          : probing ? 'Checking…' : probeError || probe?.key_ok === false ? 'Check failed'
          : probe?.key_ok === true ? 'Key verified' : 'Configured'}
        detail={!loadError && key ? key.configured ? 'Default model · ' + settings?.default_model : 'An API key is required.' : undefined}
        action={loadError ? 'Review settings' : key?.configured ? 'Manage assistant' : 'Set up assistant'}
        attention={!!loadError || !!probeError || probe?.key_ok === false} />
      <h2 className="eyebrow">
        Assistant
        <InfoHint text="The ✦ assistant is powered by NVIDIA's API catalog under your key. .env's NVIDIA_API_KEY is the baseline; a key saved here overrides it." />
      </h2>
      <FeedBanner
        error={loadError}
        retry={() => load()}
        retryLabel="Retry loading the assistant settings"
      />
      {settings === null && loadError === null && <SettingsGhost height={420} />}
      {settings !== null && key !== null && (
        <form
          className="settings-card-form"
          onSubmit={(event) => {
            event.preventDefault()
            saveRef.current?.focus()
            save()
          }}
        >
          <label>
            NVIDIA API key
            {key.configured && (
              <span className="badge">{key.source === 'env' ? 'from .env' : 'set here'}</span>
            )}
            <input
              className="field-input"
              type="password"
              autoComplete="off"
              placeholder={key.configured ? '•••••••• (configured — type to replace)' : 'nvapi-…'}
              value={keyBox}
              disabled={busy}
              onChange={(event) => {
                setKeyBox(event.target.value)
                saveState.clearError()
                removeState.clearError()
              }}
            />
          </label>
          {key.source === 'override' && (
            <BusyButton type="button" className="button" busy={removeState.status === 'saving'} inert={saveState.status === 'saving'} onClick={(event) => void removeOverride(event.currentTarget)}>
              Remove saved key
            </BusyButton>
          )}
          {key.source === 'override' && (
            <p className="settings-note">
              Removing the saved key falls back to <code>.env</code>&apos;s NVIDIA_API_KEY if one
              is set on the server.
            </p>
          )}
          <label>
            Default model
            <select
              className="field-input"
              value={modelBox}
              disabled={busy}
              onChange={(event) => {
                setModelBox(event.target.value)
                saveState.clearError()
                removeState.clearError()
              }}
            >
              {MODEL_OPTIONS.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <p className="settings-note">
            When you use the assistant, the relevant figures from your dashboard (balances,
            spending, tax numbers) are sent to NVIDIA&apos;s API under this key. The recommended
            home for the key is the server&apos;s <code>.env</code>.
          </p>
          <div className="settings-card-actions">
            <SaveButton ref={saveRef} type="submit" className="button button-primary" state={saveState} aria-disabled={removeState.status === 'saving'}>Save assistant settings</SaveButton>
            <SaveStatus state={saveState} />
            <BusyButton
              type="button"
              className="button"
              busy={probing}
              inert={busy || !key.configured}
              onClick={testKey}
            >
              Test key
            </BusyButton>
            <SaveStatus state={removeState} />
          </div>
          <FeedBanner error={probeError} />
          {probe !== null && (
            <div role="status">
              <p className="settings-note">
                {probe.key_ok === true
                  ? `Key OK (${probe.key_source === 'env' ? '.env' : 'saved here'}).`
                  : probe.key_ok === false
                    ? 'Key rejected or the catalog was unreachable.'
                    : 'No key is configured.'}
              </p>
              <ul className="settings-note">
                {probe.models.map((m) => (
                  <li key={m.key}>
                    {m.available ? '✓' : '✗'} {m.label}
                    {m.available ? '' : ' — unavailable'}
                    {/* Which catalog entry the registry key actually resolved to. A verdict
                        of "✓ Nemotron 3 Ultra 550B" alone cannot distinguish the right match
                        from a fallback the probe quietly settled on, and that distinction is
                        the whole point of testing against a real key. Truthy rather than
                        `!== null`: the field carries a server-side default, so a response
                        that predates it arrives as undefined, not null. */}
                    {m.catalog_id && (
                      <span className="settings-note-muted"> · {m.catalog_id}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </form>
      )}
    </section>
  )
}
