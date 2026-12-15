import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
// Aliased, the palette's idiom: the window-level Escape listener below needs the DOM's
// KeyboardEvent, which React's same-named type would otherwise shadow.
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Info, MessageSquarePlus, Sparkles, Square, X } from 'lucide-react'
import {
  fetchAssistantModels,
  fetchAssistantSettings,
  fetchContextPreview,
} from '../../api/assistant'
import {
  appendThinking,
  clearAssistantModel,
  readAssistantModel,
  readAssistantTranscript,
  writeAssistantModel,
  writeAssistantTranscript,
} from '../../api/assistantSession'
import type { TranscriptItem } from '../../api/assistantSession'
import { onAssistantSettingsChanged } from '../../api/assistantSettingsEvents'
import { fetchHousehold } from '../../api/household'
import { streamChat } from '../../api/assistantStream'
import type { ChatStreamHandle } from '../../api/assistantStream'
import type {
  AssistantContextIn,
  AssistantModelsOut,
  AssistantPreviewSection,
  AssistantSettingsOut,
  PersonOut,
} from '../../types/api'
import { describeContext } from './contextLabel'
import { isNavLink } from './navLink'
import { AssistantMessageBody, ComputedSummary, SaveFindingButton, SavedFindings } from './AssistantEvidence'
import AssistantDockMount from './AssistantDockMount'
import Disclosure from '../Disclosure'
import { useDetailPanel } from '../details/DetailPanelProvider'
import { explainPrompt, onExplainSelection } from '../details/explainSelection'
import Segmented from '../shell/Segmented'
import type { SegmentedOption } from '../shell/Segmented'
import type { AssistantIntent } from '../../types/assistantEvidence'
import { INSIGHT_PRESETS, samplesFor } from './samples'
import { ASSISTANT_OPEN_EVENT, readAssistantView, useAssistantViewVersion } from './viewState'
import '../panels.css'
import './assistant.css'

/** The server caps at 20; sending exactly its cap keeps 422s unreachable from here. */
const SENT_MESSAGES_CAP = 20

/** ChatMessageIn.content is `Field(max_length=8000)` server-side, and the composer is not
 *  the risk — a long ANSWER is. One over-cap reply lands in the transcript, rides every
 *  later send as history, and 422s all of them: the conversation wedges, with New chat the
 *  only way out. Truncating costs the tail of an old message the model has already used;
 *  not truncating costs the thread. */
const SENT_CONTENT_CAP = 8000

/** One drawer per app (Layout mounts it once), so a constant id is safe as an
 *  aria-controls target. */
const PREVIEW_LIST_ID = 'assistant-context-sections'

/** The conversation log's id — the Conversation tab's aria-controls target. Saved findings owns its
 *  own scrolling root (AssistantEvidence) and mounts on demand, so its tab carries none. */
const CONVERSATION_ID = 'assistant-conversation'
const ASSISTANT_TABS: readonly SegmentedOption<'chat' | 'findings'>[] = [
  { value: 'chat', label: 'Conversation' },
  { value: 'findings', label: 'Saved findings' },
]

/** One frozen empty roster: the label memo takes `people` as a dep, and a fresh literal
 *  each render would re-derive the sentence on every keystroke (ProjectionPage's idiom). */
const NO_PEOPLE: PersonOut[] = []

const MODEL_LABELS: Record<string, string> = {
  'kimi-k3': 'Kimi K3',
  'deepseek-v4-pro-0813': 'DeepSeek V4 Pro',
  'nemotron-3-ultra-550b': 'Nemotron 3 Ultra 550B',
  'nemotron-3.5-lightning': 'Nemotron 3.5 Lightning',
}

function modelLabel(key: string, models: AssistantModelsOut | null): string {
  return models?.models.find((m) => m.key === key)?.label ?? MODEL_LABELS[key] ?? key
}

/** Keeps the selection inside the catalog: a key the server has since retired — persisted
 *  from an earlier session, or a stale default — falls back to the catalog's own default,
 *  else its first available entry. Left alone while the catalog is unknown; whichever of
 *  the two fetches lands last reconciles, so their order does not matter. */
function resolveModel(key: string, models: AssistantModelsOut | null): string {
  if (models === null || models.models.some((m) => m.key === key)) return key
  return (
    models.models.find((m) => m.default && m.available)?.key ??
    models.models.find((m) => m.available)?.key ??
    key
  )
}

/** Module scope AND memoized on purpose: a streaming answer re-renders the whole
 *  transcript on every token, and an inline renderMarkdown() call in the map would
 *  re-parse every finished message each time. Defined here, not inside the drawer, so the
 *  component identity is stable across renders (react/no-unstable-nested-components). */
/** The retry affordance, with the rate-limit countdown spec §9 asks for: a 429 that came
 *  with a `retry_after` hint holds the button shut until the wait is actually over, so the
 *  obvious next click cannot earn a second 429.
 *
 *  Module scope for MessageBody's reason — a component declared inside the drawer is a new
 *  type on every render, so each streamed token would remount this and restart the count —
 *  and self-contained so the once-a-second tick re-renders the button alone, not the log.
 *
 *  prefers-reduced-motion is deliberately not consulted: a number that updates once a
 *  second is changing CONTENT, not moving anything, and the alternative that setting would
 *  buy (a disabled button with no stated reason) is worse for exactly those readers. */
function RetryCountdown({
  seconds,
  label,
  onRetry,
}: {
  /** The server's hint, or undefined when it gave none — then there is nothing to count
   *  and the button is live from the first paint, as it was before this existed. */
  seconds: number | undefined
  label: string
  onRetry: () => void
}) {
  // Whole seconds left. Seeded at mount, not in an effect, so the first paint already shows
  // the full count; a hand-edited sessionStorage transcript could carry anything, and a
  // NaN here would disable the button forever.
  const [left, setLeft] = useState(() =>
    typeof seconds === 'number' && Number.isFinite(seconds) ? Math.max(0, Math.ceil(seconds)) : 0,
  )
  // Keyed on `left`, so the timer is re-armed each tick and its cleanup really stops at
  // zero. An interval started once and left running would keep firing for as long as the
  // error bubble sits in the transcript — which is until New chat.
  useEffect(() => {
    if (left <= 0) return
    const id = setInterval(() => setLeft((n) => (n <= 1 ? 0 : n - 1)), 1000)
    return () => clearInterval(id)
  }, [left])
  return (
    <>
      {left > 0 && (
        // aria-live="off" against the enclosing role="alert": without it every tick would
        // be announced, assertively, once a second. The text stays in the accessibility
        // tree for a reader who navigates to it — it just stops interrupting them.
        <p className="assistant-meta" aria-live="off">
          Retry in {left}s
        </p>
      )}
      <button type="button" className="button" disabled={left > 0} onClick={onRetry}>
        Retry with {label}
      </button>
    </>
  )
}

/** The header's controls. Inside the shared panel they render in the panel's own chrome row
 *  (`DetailPanelRequest.actions`, spec §4); standalone they sit in the drawer's header. Module scope
 *  so the element type is stable across the drawer's per-token re-renders. */
function AssistantHeaderActions({ model, models, defaultModel, settingsFailed, streaming, onModel, onNewChat }: {
  model: string
  models: AssistantModelsOut | null
  defaultModel?: string
  settingsFailed: boolean
  streaming: boolean
  onModel: (key: string) => void
  onNewChat: () => void
}) {
  return (
    <>
      <select
        className="assistant-model-select"
        aria-label="Model"
        value={model}
        disabled={streaming || model === ''}
        title={model === '' ? undefined : `${modelLabel(model, models)} — ${model === defaultModel ? 'default from Settings' : 'for this chat; New chat uses the Settings default'}`}
        onChange={(event) => onModel(event.target.value)}
      >
        {model === '' && <option value="">{settingsFailed ? 'Model unavailable' : 'Loading model…'}</option>}
        {(
          models?.models ?? (model === '' ? [] : [
            {
              key: model,
              label: modelLabel(model, null),
              available: true,
              supports_tools: true,
              default: true,
              catalog_id: null,
            },
          ])
        ).map((m) => (
          <option key={m.key} value={m.key} disabled={!m.available}>
            {m.label}
            {m.available ? '' : ' (unavailable)'}
          </option>
        ))}
      </select>
      <button type="button" className="assistant-icon-button assistant-new-chat" aria-label="New chat" title="New chat" onClick={onNewChat}>
        <MessageSquarePlus className="assistant-new-chat-icon" size={14} aria-hidden="true" />
        <span className="assistant-new-chat-label">New chat</span>
      </button>
    </>
  )
}

export default function AssistantDrawer({ launcherHost }: { launcherHost?: HTMLElement | null }) {
  const location = useLocation()
  const panel = useDetailPanel()
  const openPanel = panel?.open
  const closePanel = panel?.close
  const updatePanel = panel?.update
  const [portalHost] = useState(() => document.createElement('div'))
  const viewVersion = useAssistantViewVersion()
  const [open, setOpen] = useState(false)
  const [openRequest, setOpenRequest] = useState(0)
  const requestOpen = useCallback(() => { setOpen(true); setOpenRequest((n) => n + 1) }, [])
  // The conversation lives in the dock (2026-12-09 dialog surfaces spec §3.1, I8): it is showing while it is the
  // dock's entry, an evidence dialog standing over it or not.
  const visible = open && (!panel || panel.dockId === 'assistant')
  const [tab, setTab] = useState<'chat' | 'findings'>('chat')
  const [findingsRevision, setFindingsRevision] = useState(0)
  const [pendingSelection, setPendingSelection] = useState<{ prompt: string; context: AssistantContextIn } | null>(null)
  const selectionSent = useRef<unknown>(null)
  const lastRequest = useRef<{ context: AssistantContextIn; intent?: AssistantIntent } | null>(null)
  const [settings, setSettings] = useState<AssistantSettingsOut | null>(null)
  const [settingsFailed, setSettingsFailed] = useState(false)
  const [models, setModels] = useState<AssistantModelsOut | null>(null)
  const [model, setModel] = useState('')
  // Sanitised on the way in: a tab closed mid-stream persisted the pending item WITH its
  // `status`, and restoring that would paint a spinner for a stream that died with the tab —
  // no event is ever coming to clear it. The mirror effect then re-persists it cleaned.
  const [transcript, setTranscript] = useState<TranscriptItem[]>(() =>
    readAssistantTranscript().map((item) =>
      item.status === undefined ? item : { ...item, status: undefined },
    ),
  )
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [previewSections, setPreviewSections] = useState<AssistantPreviewSection[] | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)
  // The roster the "Seeing:" chip names an owner through. Its own fetch and its own
  // failure, on the pages' isolated-fetch posture: a household hiccup costs the chip one
  // segment and nothing else. Asked once, and only after the drawer has been OPENED — the
  // launcher rides every page, and an unopened drawer must cost no request at all.
  const [people, setPeople] = useState<PersonOut[]>(NO_PEOPLE)
  const rosterAsked = useRef(false)
  const launcherRef = useRef<HTMLButtonElement>(null)
  const drawerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const messagesRef = useRef<HTMLDivElement>(null)
  const handleRef = useRef<ChatStreamHandle | null>(null)
  const modelsRef = useRef<AssistantModelsOut | null>(null)
  const settingsRef = useRef<AssistantSettingsOut | null>(null)
  const settingsSeq = useRef(0)
  const modelsSeq = useRef(0)
  // Whether the log is following new content. Flipped by the reader's own scrolling and
  // re-armed by each send — asking a question is a request to watch the answer arrive.
  const stickToBottom = useRef(true)
  // Guards a late stream event after New chat wiped the transcript: each send bumps it,
  // and handlers compare before touching state (the pages' seqRef idiom).
  const sendSeq = useRef(0)
  useEffect(() => () => { sendSeq.current += 1; handleRef.current?.abort() }, [])
  // The same idiom for the context preview: open/close/reopen must not paint sections
  // fetched for a page the user has since left.
  const previewSeq = useRef(0)
  // What the in-flight (or just-failed) answer was asked about. A pre-token failure DROPS
  // the user bubble (spec §9), so after one the transcript can no longer name the question
  // Retry has to resend.
  const lastQuestion = useRef('')

  // Transcript mirrors to sessionStorage on every change — storage always holds "what
  // would be lost" (the wizard-draft posture).
  useEffect(() => {
    writeAssistantTranscript(transcript)
  }, [transcript])

  const chooseModel = useCallback((key: string) => {
    setModel(key)
    if (settingsRef.current !== null) writeAssistantModel(key, settingsRef.current.default_model)
  }, [])

  // An explicit open also raises a retained assistant from beneath its evidence panel.
  useEffect(() => {
    window.addEventListener(ASSISTANT_OPEN_EVENT, requestOpen)
    return () => window.removeEventListener(ASSISTANT_OPEN_EVENT, requestOpen)
  }, [requestOpen])

  // `html { scrollbar-gutter: stable }` (index.css) permanently reserves the scrollbar's
  // column, and a fixed element's `right` is measured INSIDE it — so the launcher's
  // `right: 1.25rem` reads ~15px further from the window edge than the identical value on
  // `bottom` does, which is exactly the lopsided corner the user reported. The gutter is a
  // runtime measurement (it varies by platform, by zoom, and with overlay-scrollbar
  // settings), so it is published as a custom property here and added back to the bottom
  // inset in assistant.css. Re-measured on resize because zoom changes it mid-session.
  useEffect(() => {
    if (launcherHost !== undefined) return
    const measure = () => {
      // The ROOT BOX's rendered width, not clientWidth: under scrollbar-gutter: stable Chrome
      // reports documentElement.clientWidth === innerWidth even with a live scrollbar
      // (measured 1440/1440/1425 on 2026-09-02), so only the box width sees the gutter.
      const gutter = Math.max(
        0,
        window.innerWidth - document.documentElement.getBoundingClientRect().width,
      )
      document.documentElement.style.setProperty('--assistant-scrollbar-gutter', `${gutter}px`)
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [launcherHost])

  const adoptSettings = useCallback((next: AssistantSettingsOut) => {
    settingsRef.current = next
    setSettings(next)
    setSettingsFailed(false)
    setModel(resolveModel(readAssistantModel(next.default_model) ?? next.default_model, modelsRef.current))
  }, [])

  const refreshModels = useCallback(() => {
    const seq = ++modelsSeq.current
    fetchAssistantModels()
      .then((catalog) => {
        if (seq !== modelsSeq.current) return
        modelsRef.current = catalog
        setModels(catalog)
        // A catalog that arrives first must not invent a selection before Settings loads.
        setModel(current => current === '' ? current : resolveModel(current, catalog))
      })
      .catch(() => {
        if (seq !== modelsSeq.current) return
        modelsRef.current = null
        setModels(null)
      })
  }, [])

  // Refresh on each explicit open, including changes made in another browser tab. The
  // saved default is authoritative unless the reader deliberately chose a chat override.
  useEffect(() => {
    if (!open) return
    const seq = ++settingsSeq.current
    fetchAssistantSettings()
      .then(next => { if (seq === settingsSeq.current) adoptSettings(next) })
      .catch(() => { if (seq === settingsSeq.current) setSettingsFailed(true) })
    refreshModels()
    return () => { settingsSeq.current += 1; modelsSeq.current += 1 }
  }, [open, openRequest, adoptSettings, refreshModels])

  // The panel stays mounted while Settings saves. Apply its successful echo immediately,
  // and prevent an earlier GET from restoring the old default when it finally arrives.
  useEffect(() => onAssistantSettingsChanged(next => {
    settingsSeq.current += 1
    adoptSettings(next)
    if (open) refreshModels()
  }), [open, adoptSettings, refreshModels])

  // Focus hand-off on open: into the composer if it is already there, else the drawer ROOT
  // (tabIndex -1) — settings may still be loading, or there may be no composer at all (not
  // configured, or the settings fetch failed). Opening a panel and leaving focus behind on
  // the page is what strands screen-reader and keyboard users; Escape itself no longer
  // depends on this, the window listener below covers that.
  useEffect(() => {
    if (!open) return
    if (inputRef.current !== null) inputRef.current.focus()
    else drawerRef.current?.focus()
  }, [open])

  // The composer arrives a commit later, when the settings fetch lands. Hand focus on to
  // it — but ONLY if focus is still parked on the placeholder the effect above chose. By
  // then the reader may have tabbed to the model picker or clicked into the transcript,
  // and a late fetch must never yank them out of wherever they went.
  useEffect(() => {
    if (!open || inputRef.current === null) return
    if (document.activeElement === drawerRef.current) inputRef.current.focus()
  }, [open, settings])

  // Follow the newest message as tokens land — but only while the reader is still parked at
  // the bottom. Someone scrolled up re-reading an earlier answer must not be yanked back
  // down by the next token. Keyed on the transcript, not unkeyed: an unkeyed effect re-pins
  // on EVERY render, so each keystroke in the composer would slam the log down too.
  // `open` is a dep because reopening mounts a FRESH messages div at scrollTop 0: without
  // it a settled transcript reopens showing its oldest message.
  useEffect(() => {
    const el = messagesRef.current
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
  }, [transcript, open])

  const onMessagesScroll = () => {
    const el = messagesRef.current
    if (el === null) return
    // ~40px of slack: fractional scroll maths and a half-rendered last line mean a reader
    // who IS at the bottom rarely measures as exactly zero.
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
  }

  const close = () => {
    setOpen(false)
    closePanel?.('assistant')
    setPreviewOpen(false)
    launcherRef.current?.focus()
  }

  // Escape closes from ANYWHERE while the drawer is open. The root's onKeyDown only sees
  // events raised inside the drawer, and this is a complementary region, not a modal —
  // nothing traps focus, so a single click on the page behind it would otherwise leave the
  // drawer keyboard-uncloseable. Window-level and unkeyed (the palette's idiom): the
  // listener re-registers each render, so `close` is never a stale closure.
  useEffect(() => {
    if (!open || panel) return
    const onKey = (event: KeyboardEvent) => {
      // defaultPrevented means something on top already answered this Escape — the palette
      // (z 20, above the drawer), the drawer's own root handler, a page's dialog. Closing
      // underneath it would dismiss two things with one keypress.
      if (event.key !== 'Escape' || event.defaultPrevented) return
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const buildContext = (): AssistantContextIn => ({
    route: location.pathname,
    search: Object.fromEntries(new URLSearchParams(location.search).entries()),
    view: readAssistantView(),
  })

  useEffect(() => {
    if (!open || rosterAsked.current) return
    rosterAsked.current = true
    fetchHousehold()
      .then((household) => setPeople(household.people))
      .catch(() => undefined) // no roster: the chip omits the owner rather than printing an id
  }, [open])

  // NOT buildContext(): that one snapshots at SEND time on purpose. This is the same three
  // fields read for the chip, re-derived whenever the route, its params or the published
  // view move.
  const contextLabel = useMemo(() => {
    void viewVersion // re-derive when a page republishes its view
    return describeContext(
      {
        route: location.pathname,
        search: Object.fromEntries(new URLSearchParams(location.search).entries()),
        view: readAssistantView(),
      },
      people,
    )
  }, [location.pathname, location.search, viewVersion, people])

  const togglePreview = () => {
    const next = !previewOpen
    setPreviewOpen(next)
    if (!next) return
    // Bumped per open: a slow answer from a previous open lands on a stale sequence and is
    // dropped rather than described as what the assistant can see NOW.
    const seq = ++previewSeq.current
    setPreviewSections(null)
    fetchContextPreview(buildContext())
      .then((p) => {
        if (seq === previewSeq.current) setPreviewSections(p.sections)
      })
      .catch(() => {
        if (seq === previewSeq.current) setPreviewSections([])
      })
  }

  const nextModelAfter = (current: string, catalog = models): string | undefined =>
    catalog?.models.find((m) => m.available && m.key !== current)?.key

  /** `base` lets a retry hand in the transcript it just pruned: this commits a whole array,
   *  so a functional update queued by the caller would be clobbered by the stale closure. */
  const send = (text: string, withModel?: string, base?: TranscriptItem[], request?: { context: AssistantContextIn; intent?: AssistantIntent }) => {
    const chosenModel = withModel ?? model
    const content = text.trim()
    if (content === '' || streaming || settings === null || (request?.intent === undefined && !settings.key.configured)) return
    // Below the guard: a rejected send must not leave the model picker showing a model that
    // was never asked anything.
    if (withModel !== undefined) chooseModel(withModel)
    const seq = ++sendSeq.current
    const asked = JSON.parse(JSON.stringify(request?.context ?? buildContext())) as AssistantContextIn
    lastRequest.current = { context: asked, intent: request?.intent }
    lastQuestion.current = content
    stickToBottom.current = true
    const userItem: TranscriptItem = { role: 'user', content, contextLabel: describeContext(asked, people), contextSnapshot: asked, intent: request?.intent }
    // Seeded WITH a status, not empty: with a real key the first token can be twenty
    // seconds out, and an empty bubble for twenty seconds reads as broken. This one word
    // is on screen from the keystroke — before the request has even left — and the server's
    // own `status` events overwrite it as soon as it can say something more specific.
    const pendingAnswer: TranscriptItem = {
      role: 'assistant',
      content: '',
      tools: [],
      status: 'Sending…',
    }
    const history = [...(base ?? transcript), userItem]
    setTranscript([...history, pendingAnswer])
    setInput('')
    setStreaming(true)
    let receivedTokens = false

    // All handlers funnel through this: replace the LAST item (the pending answer).
    const patchAnswer = (patch: (current: TranscriptItem) => TranscriptItem) => {
      if (seq !== sendSeq.current) return
      setTranscript((current) => {
        const last = current.at(-1)
        // The stream module promises nothing follows a terminal event, so the tail IS our
        // pending answer. Checked anyway: if that invariant ever slips, a late token must
        // be dropped rather than written into a user bubble or over a reported error.
        if (last === undefined || last.role !== 'assistant' || last.error !== undefined)
          return current
        const next = [...current]
        next[next.length - 1] = patch(last)
        return next
      })
    }

    const handle = streamChat(
      {
        model: chosenModel,
        context: asked,
        ...(request?.intent ? { intent: request.intent } : {}),
        // Empty-content items (error stubs, stopped placeholders) never ride upstream —
        // some completion endpoints reject empty assistant messages outright.
        messages: history
          .filter((item) => item.content.trim() !== '')
          .slice(-SENT_MESSAGES_CAP)
          .map(({ role, content: c }) => ({ role, content: c.slice(0, SENT_CONTENT_CAP) })),
      },
      {
        onComputedSummary: (evidence) => {
          receivedTokens = true
          patchAnswer((item) => ({ ...item, evidence, status: 'Writing an explanation…' }))
        },
        onEvidence: (evidence) => patchAnswer((item) => ({ ...item, evidence })),
        onNotice: (notice) =>
          patchAnswer((item) => ({
            ...item,
            notice: `Trying ${modelLabel(notice.to, models)} after ${modelLabel(notice.from, models)} was unavailable.`,
            // A failover restarts the answer on a different model, so whatever reasoning is
            // on screen belongs to one that is no longer running. Dropped rather than left
            // to be read as the new model's.
            thinking: undefined,
          })),
        onStatus: (text2) => patchAnswer((item) => ({ ...item, status: text2 })),
        onThinking: (text2) =>
          patchAnswer((item) => ({ ...item, thinking: appendThinking(item.thinking, text2) })),
        onToolStart: (tool) =>
          patchAnswer((item) => ({
            ...item,
            tools: [...(item.tools ?? []), { ...tool, done: false }],
          })),
        onToolResult: (tool) =>
          patchAnswer((item) => ({
            ...item,
            tools: (item.tools ?? []).map((t) =>
              t.name === tool.name && !t.done
                ? {
                    ...t,
                    summary: tool.summary,
                    done: true,
                    // Spread only when there IS one: writing `link: undefined` would
                    // persist a key JSON then drops, so a rehydrated transcript would
                    // not match the one on screen.
                    ...(tool.link === undefined ? {} : { link: tool.link }),
                  }
                : t,
            ),
          })),
        onToken: (text2) => {
          receivedTokens = true
          // The first token IS the progress report: a status line left underneath the answer
          // would claim the assistant is still deciding what to do while it is plainly
          // answering. Cleared unconditionally — it is already undefined after the first.
          patchAnswer((item) => ({ ...item, content: item.content + text2, status: undefined }))
        },
        onDone: (done) => {
          if (seq !== sendSeq.current) return
          patchAnswer((item) => ({ ...item, model: done.model_used, status: undefined,
            notice: item.notice?.replace(/^Trying (.+) after (.+) was unavailable\.$/, 'Answered by $1 — $2 was unavailable.'),
          }))
          setStreaming(false)
        },
        onError: (error) => {
          if (seq !== sendSeq.current) return
          const retryModel = nextModelAfter(chosenModel, modelsRef.current)
          setStreaming(false)
          if (!receivedTokens) {
            // Nothing arrived: drop the pair and give the question back (spec §9).
            setTranscript((current) => current.slice(0, -2))
            setInput(content)
            setTranscript((current) => [
              ...current,
              {
                role: 'assistant',
                content: '',
                error: { ...error, retryModel },
              },
            ])
            return
          }
          patchAnswer((item) => ({
            ...item,
            status: undefined,
            error: { ...error, retryModel },
          }))
        },
      },
    )
    handleRef.current = handle
    // Outcomes the handlers never see — the 401 redirect, an abort raised elsewhere —
    // still resolve `finished` (F3's contract). Without this the Stop button could outlive
    // the stream it belongs to.
    void handle.finished.then(() => {
      if (seq === sendSeq.current) setStreaming(false)
    })
  }

  const stop = () => {
    sendSeq.current += 1
    handleRef.current?.abort()
    setStreaming(false)
    setTranscript((current) => {
      if (current.length === 0) return current
      const next = [...current]
      const last = next[next.length - 1]
      // status cleared with it: nothing is in flight any more, and a persisted "Reading your
      // spending…" would outlive the stream it described.
      if (last.role === 'assistant')
        next[next.length - 1] = { ...last, stopped: true, status: undefined }
      return next
    })
  }

  const retryWith = (retryModel: string) => {
    // Replay the whole failed turn: prune the errored answer AND the question it belonged
    // to, because send() re-appends both. Leaving the question behind would bubble it twice
    // (and send it twice) after a failure that arrived mid-answer.
    let base = transcript
    if (base.length > 0 && base[base.length - 1].error !== undefined) base = base.slice(0, -1)
    const asked = base.length > 0 && base[base.length - 1].role === 'user' ? base.at(-1) : undefined
    if (asked !== undefined) base = base.slice(0, -1)
    // A pre-token failure already dropped the question bubble (spec §9), so the transcript
    // can no longer name it — the send that failed remembered it instead.
    const question = asked?.content ?? lastQuestion.current
    if (question === '') return
    send(question, retryModel, base, asked?.contextSnapshot ? { context: asked.contextSnapshot, intent: asked.intent } : lastRequest.current ?? undefined)
  }

  const newChat = useCallback(() => {
    sendSeq.current += 1
    handleRef.current?.abort()
    setStreaming(false)
    setTranscript([])
    clearAssistantModel()
    setModel(settingsRef.current === null ? '' : resolveModel(settingsRef.current.default_model, modelsRef.current))
    setTab('chat')
  }, [])

  const onComposerKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send(input)
    } else if (event.key === 'Escape' && !panel) {
      // Inside the shared panel the provider owns Escape — one level at a time (spec §4).
      event.preventDefault()
      close()
    }
  }

  const configured = settings?.key.configured === true
  // Hoisted out of the JSX: an inline `configured && [...].map(cb)` makes the React Compiler's
  // react-hooks/refs rule read `send` (which reads refs) as a render-time ref access.
  const presetChips = configured ? [...INSIGHT_PRESETS, ...samplesFor(location.pathname)] : []

  // Latest-ref (the EChart idiom): the open effect hands the panel its first actions without listing
  // model/models/streaming as deps — re-running open() on those would re-raise the assistant and
  // POP any evidence panel stacked above it. The update effect keeps them current afterwards.
  const headerActionsRef = useRef<ReactNode>(null)
  useEffect(() => {
    headerActionsRef.current = <AssistantHeaderActions model={model} models={models} defaultModel={settings?.default_model} settingsFailed={settingsFailed} streaming={streaming} onModel={chooseModel} onNewChat={newChat} />
  }, [model, models, settings, settingsFailed, streaming, chooseModel, newChat])
  useEffect(() => {
    if (!open || !openPanel) return
    openPanel({
      id: 'assistant',
      title: 'Assistant',
      content: <AssistantDockMount host={portalHost} />,
      actions: headerActionsRef.current,
      // The dock — the one surface that stays beside the page (2026-12-09 dialog surfaces spec §3.1).
      surface: 'dock',
      // Non-modal (spec §4, audit G1): in overlay mode the page stays live — no backdrop, no inert.
      modal: false,
      onClose: () => { setOpen(false); setPreviewOpen(false) },
    })
  }, [open, openRequest, openPanel, portalHost])
  // One source for the element: the ref effect above (declared first, so it commits first) builds
  // it, and this pushes that same node. Its inputs stay in the dep list even though the
  // body no longer names them — they are what makes this re-run when the actions change.
  useEffect(() => {
    if (!open || !updatePanel) return
    updatePanel('assistant', { actions: headerActionsRef.current })
  }, [open, updatePanel, model, models, settings, settingsFailed, streaming, chooseModel, newChat])
  useEffect(() => () => closePanel?.('assistant'), [closePanel])

  useEffect(() => onExplainSelection((selection) => {
    const source = new URL(selection.sourceRoute, window.location.origin)
    setPendingSelection({
      prompt: explainPrompt(selection),
      context: { route: source.pathname, search: Object.fromEntries(source.searchParams.entries()), view: JSON.parse(JSON.stringify(readAssistantView())), selection },
    })
    setTab('chat')
    requestOpen()
  }), [requestOpen])
  const sendRef = useRef(send)
  useEffect(() => { sendRef.current = send })
  useEffect(() => {
    if (!pendingSelection || streaming || settings === null || selectionSent.current === pendingSelection) return
    selectionSent.current = pendingSelection
    void Promise.resolve().then(() => {
      sendRef.current(pendingSelection.prompt, undefined, undefined, { context: pendingSelection.context, intent: 'selection' })
      setPendingSelection(null)
    })
  }, [pendingSelection, streaming, settings])

  const drawer = open && (
        <div
          ref={drawerRef}
          className={`assistant-drawer${panel ? ' assistant-drawer-coordinated' : ''}`}
          role="complementary"
          aria-label="Assistant"
          // Focusable by the open effect above only — never a tab stop of its own (the
          // #main and palette idiom).
          tabIndex={-1}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !panel) {
              event.preventDefault()
              close()
            }
          }}
        >
          {/* Standalone only (tests, embeds): inside the shared panel the title, the model picker,
              New chat and Close all live in the panel's own chrome row (spec §4, audit B2). */}
          {!panel && (
            <div className="assistant-header">
              <span className="assistant-title">
                <span aria-hidden="true">✦</span> Assistant
              </span>
              <AssistantHeaderActions model={model} models={models} defaultModel={settings?.default_model} settingsFailed={settingsFailed} streaming={streaming} onModel={chooseModel} onNewChat={newChat} />
              <button
                type="button"
                className="assistant-icon-button assistant-close"
                aria-label="Close assistant"
                onClick={close}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          )}
          {/* One row (audit E5): what the assistant is looking at, the (i) that lists it, the views.
              Always visible — the tabs live here, so the row cannot hide with the conversation. */}
          <div className="assistant-context">
            <span className="assistant-context-label" title={contextLabel}>
              Context: {contextLabel}
            </span>
            <button
              type="button"
              className="assistant-context-toggle"
              aria-label="What the assistant can see"
              title="What the assistant can see"
              aria-expanded={previewOpen}
              aria-controls={PREVIEW_LIST_ID}
              onClick={togglePreview}
            >
              <Info size={13} aria-hidden="true" />
            </button>
            <Segmented variant="tabs" size="sm" ariaLabel="Assistant views" value={tab} onChange={setTab} options={ASSISTANT_TABS} panelIds={{ chat: CONVERSATION_ID }} />
            {previewOpen && (
              <ul id={PREVIEW_LIST_ID} className="assistant-context-sections">
                {previewSections === null ? (
                  <li>Loading…</li>
                ) : previewSections.length === 0 ? (
                  <li>Couldn&apos;t load the preview.</li>
                ) : (
                  previewSections.map((section) => (
                    <li key={section.name}>
                      {section.name} — {section.rows} row{section.rows === 1 ? '' : 's'}
                    </li>
                  ))
                )}
              </ul>
            )}
          </div>
          {tab === 'findings' && <SavedFindings revision={findingsRevision} />}
          <div
            className="assistant-messages"
            id={CONVERSATION_ID}
            hidden={tab !== 'chat'}
            role="log"
            aria-label="Conversation"
            // Busy while tokens stream: a live log would otherwise announce every
            // fragment as it lands. Cleared on done/error, when the finished answer is
            // announced once.
            aria-busy={streaming}
            ref={messagesRef}
            onScroll={onMessagesScroll}
          >
            {settingsFailed && (
              <div className="assistant-error" role="alert">
                Couldn&apos;t reach the assistant service.
              </div>
            )}
            {settings !== null && !configured && (
              <p className="assistant-setup-note">
                Computed month reviews are available. Add a provider key in <Link to="/settings?section=integrations#assistant">Settings</Link> to enable written explanations and other questions.
              </p>
            )}
            {pendingSelection && streaming && <p className="assistant-meta" role="status">Your selected chart point is queued. Finish or stop this answer to continue.</p>}
            {transcript.length === 0 && (
              <div className="assistant-samples">
                {/* The computed review first, on the chips' own grammar (spec §4). It needs no provider
                    key — send() lets an intent through unconfigured — so it is not gated on `configured`. */}
                <button
                  type="button"
                  className="assistant-sample-chip"
                  disabled={streaming || settings === null}
                  onClick={() => send('Review the latest completed month.', undefined, undefined, { context: buildContext(), intent: 'month_review' })}
                >
                  Review latest completed month
                </button>
                {presetChips.map((sample) => (
                  <button
                    key={sample.label}
                    type="button"
                    className="assistant-sample-chip"
                    onClick={() => send(sample.prompt, undefined, undefined, sample.intent ? { context: buildContext(), intent: sample.intent } : undefined)}
                  >
                    {sample.label}
                  </button>
                ))}
              </div>
            )}
            {transcript.map((item, index) =>
              item.role === 'user' ? (
                <div key={index} className="assistant-msg assistant-msg-user">
                  {item.content}
                  {item.contextLabel && <small className="assistant-question-context">{item.contextLabel}</small>}
                </div>
              ) : (
                <div key={index} className="assistant-msg assistant-msg-assistant">
                  {item.notice && <p className="assistant-notice">{item.notice}</p>}
                  {item.evidence && <ComputedSummary bundle={item.evidence} />}
                  {(item.tools ?? []).length > 0 && (
                    // Wrapped so the chips are their own wrapping flex row: as bare inline
                    // elements they shared a line box with the answer's first paragraph and
                    // their margins fought its.
                    <div className="assistant-tools">
                      {(item.tools ?? []).map((tool, t) => (
                        <span key={t} className="assistant-tool-chip">
                          <span aria-hidden="true">⚙</span> {tool.name}
                          {tool.done ? '' : '…'}
                          {tool.link !== undefined && isNavLink(tool.link.to) && (
                            <>
                              {' '}
                              <Link className="assistant-tool-link" to={tool.link.to}>
                                {tool.link.label}
                              </Link>
                            </>
                          )}
                        </span>
                      ))}
                    </div>
                  )}
                  {/* Only for the item still streaming, and only while it has nothing to
                      show: an earlier empty bubble (a stopped answer) must not sprout a
                      spinner because a LATER send is in flight. */}
                  {streaming &&
                    index === transcript.length - 1 &&
                    item.content === '' &&
                    item.error === undefined && (
                      <div className="assistant-progress">
                        <span className="assistant-spinner" aria-hidden="true" />{' '}
                        {item.status ?? 'Working…'}
                      </div>
                    )}
                  {item.thinking !== undefined && item.thinking !== '' && (
                    // `open` flips true → undefined the instant the answer starts, which takes
                    // the Disclosure from controlled to uncontrolled: that one flip collapses
                    // the block and then hands it over — a reader who opens it back up is never
                    // stamped shut again by the next token.
                    <Disclosure
                      className="assistant-thinking"
                      open={item.content === '' ? true : undefined}
                      summary={item.content === '' ? 'Reasoning…' : 'Reasoning'}
                    >
                      {/* Plain text, not markdown: a reasoning stream is half-formed by
                          definition, and a stray ``` or | would render as a broken table. */}
                      <div className="assistant-thinking-body">{item.thinking}</div>
                    </Disclosure>
                  )}
                  {item.content !== '' && <AssistantMessageBody text={item.content} metrics={item.evidence?.metrics} />}
                  {item.stopped && <p className="assistant-meta">Stopped.</p>}
                  {item.model && !item.error && (
                    <p className="assistant-meta">{modelLabel(item.model, models)}</p>
                  )}
                  {item.error && (
                    <div className="assistant-error" role="alert">
                      {item.content !== '' && <strong>Partial answer. </strong>}
                      {item.error.message}
                      {item.error.kind === 'bad_key' && (
                        <p>
                          <Link to="/settings?section=integrations#assistant">Fix the key in Settings →</Link>
                        </p>
                      )}
                      {item.error.kind !== 'bad_key' && (item.error.retryModel ?? nextModelAfter(item.model ?? model)) && (
                        // No `key` needed to restart the count after a second failure:
                        // retrying always passes through a no-error transcript state, which
                        // unmounts this and takes its state with it.
                        <RetryCountdown
                          seconds={item.error.retry_after}
                          label={modelLabel(item.error.retryModel ?? nextModelAfter(item.model ?? model) ?? model, models)}
                          onRetry={() => retryWith(item.error?.retryModel ?? nextModelAfter(item.model ?? model) ?? model)}
                        />
                      )}
                    </div>
                  )}
                  {item.evidence && !(streaming && index === transcript.length - 1) && <SaveFindingButton
                    question={transcript[index - 1]?.role === 'user' ? transcript[index - 1].content : item.evidence.title}
                    content={item.content} model={item.model} bundle={item.evidence}
                    onSaved={() => setFindingsRevision((n) => n + 1)} />}
                </div>
              ),
            )}
          </div>
          {(configured || streaming) && tab === 'chat' && (
            <div className="assistant-composer">
              <textarea
                ref={inputRef}
                aria-label="Ask the assistant"
                placeholder="Ask about what you're looking at…"
                value={input}
                rows={2}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={onComposerKeyDown}
              />
              {streaming ? (
                <button type="button" className="button" aria-label="Stop" onClick={stop}>
                  <Square size={13} aria-hidden="true" /> Stop
                </button>
              ) : (
                <button
                  type="button"
                  className="button button-primary"
                  disabled={input.trim() === ''}
                  onClick={() => send(input)}
                >
                  Send
                </button>
              )}
            </div>
          )}
        </div>
  )
  const launcher = (
    <button ref={launcherRef} type="button" className="assistant-launcher"
      aria-label={launcherHost && visible ? 'Hide assistant' : 'Open assistant'}
      title={launcherHost && visible ? 'Hide assistant' : 'Ask assistant'}
      aria-expanded={visible} hidden={!launcherHost && panel !== null && panel.dockId === 'assistant'}
      onClick={() => (visible ? close() : requestOpen())}>
      <Sparkles size={17} aria-hidden="true" />
      {launcherHost && <span>{visible ? 'Hide assistant' : 'Ask assistant'}</span>}
    </button>
  )
  return (
    <>
      {launcherHost ? createPortal(launcher, launcherHost) : launcherHost === undefined && launcher}
      {panel && drawer ? createPortal(drawer, portalHost) : drawer}
    </>
  )
}
