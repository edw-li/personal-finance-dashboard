import { useLayoutEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { useDetailPanel } from '../components/details/DetailPanelProvider'
import { useDialogCompanion } from '../components/dialog/companion'
import { chapterOf } from './anchors'
import { GUIDE } from './content'
import { useGuideSession } from './guideSession'
import { useLinkOverDialogs } from './linkOverDialogs'
import SetupProgressProvider from './SetupProgressProvider'
import TaskDetail from './TaskDetail'
import '../pages/GuidePage.css'
import './guideCompanion.css'

export default function GuideCompanion() {
  const session = useGuideSession()
  const inspector = useDetailPanel()
  const bodyRef = useRef<HTMLDivElement>(null)
  const taskId = session?.taskId
  const previousTask = useRef(taskId)
  useLayoutEffect(() => {
    if (previousTask.current === taskId) return
    previousTask.current = taskId
    if (bodyRef.current) bodyRef.current.scrollTop = 0
    if (document.activeElement?.closest('.guide-companion')) {
      document.getElementById('guide-companion-task')?.focus({ preventScroll: true })
    }
  }, [taskId])
  // Folds for the dock (the assistant) only (2026-12-09 dialog surfaces spec §10.1, I8). A dialog leaves it live
  // (2026-12-09 dialog polish spec §8.2, D43, replacing D19): registered with the provider, it stays readable and
  // clickable above the dim while everything beside it is inert, and guideCompanion.css keeps the dialogs clear of
  // it. Folded, it is a page element again, under the dim with the page.
  const dockId = inspector?.dockId ?? null
  const suspended = dockId !== null
  const companionRef = useDialogCompanion(!suspended)
  // Its links, followed over a live dialog, close the dialogs first, at the reader's word (§8.2), as its task link does.
  const followOverDialogs = useLinkOverDialogs()
  if (!session?.taskId) return null
  const card = GUIDE.flatMap((chapter) => chapter.cards).find((card) => [...card.tasks, ...(card.more ?? [])].some((task) => task.id === session.taskId))
  const tasks = card ? [...card.tasks, ...(card.more ?? [])] : []
  const index = tasks.findIndex((task) => task.id === session.taskId)
  const task = tasks[index]
  const inGuide = task ? `/guide?section=${chapterOf(task.id)}#${task.id}` : '/guide'
  return (
    <aside ref={companionRef} className={`guide-companion${suspended ? ' guide-companion-paused' : ''}`} aria-label="Guide instructions" onKeyDown={(event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); session.close() }
    }}>
      <div className="guide-companion-head">
        <div><span className="eyebrow">Follow along</span><p>{card?.title ?? 'Guide'}</p></div>
        <button type="button" className="button" aria-label="Close guide instructions" onClick={session.close}>Close ×</button>
      </div>
      {suspended ? <div className="guide-companion-body"><p>Your instructions are kept while the assistant is open.</p><button type="button" className="button" onClick={() => { if (dockId !== null) inspector?.close(dockId) }}>Return to instructions</button></div> : (
        <div className="guide-companion-body" ref={bodyRef}>
          {task ? <SetupProgressProvider key={task.id.startsWith('setup-') ? 'setup' : 'reference'} enabled={task.id.startsWith('setup-')}>
            <TaskDetail task={task} id="guide-companion-task" companion watch={card?.watch}
              step={{ index, count: tasks.length, numbered: card?.numbered === true, previous: tasks[index - 1] ?? null, next: tasks[index + 1] ?? null, onGo: (next) => session.select(next.id) }} />
            <Link className="guide-return" to={inGuide} onClick={(event) => followOverDialogs(event, inGuide)}>Back to this task in the Guide →</Link>
          </SetupProgressProvider> : <p>This instruction link is no longer available. <Link to={inGuide} onClick={(event) => followOverDialogs(event, inGuide)}>Open the Guide</Link> to find a task.</p>}
        </div>
      )}
    </aside>
  )
}
