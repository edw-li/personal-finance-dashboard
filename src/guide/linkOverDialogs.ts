import type { MouseEvent } from 'react'
import { createPath, resolvePath, useLocation, useNavigate } from 'react-router-dom'
import { useDetailPanel } from '../components/details/DetailPanelProvider'

/**
 * A link in the guide's follow-along panel, followed while a dialog is open (2026-12-09 dialog polish spec §8.2).
 *
 * The companion stays live above the dim (D43), so its links can be followed with a dialog open. Followed at once, a
 * link to another page takes the page away, and with it what was typed in the dialog; one to another section of the
 * same page leaves a form dialog open over a section that is now hidden, and when that dialog closes, its caret has
 * nowhere to go back to. So over a live dialog, a link's plain click is first the reader's close of the dialog layer,
 * as the dialog's × makes it (closeDialogsForReader): "Discard your changes?" when a dialog would lose typed input.
 * Once the layer has closed, the link is followed as its <Link> would follow it: an address already shown is
 * replaced, never pushed again. Keep editing follows nothing, and a busy dialog holds the link as it holds its ×.
 *
 * Every other click is the <Link>'s own, untouched: any click with no dialog open, and a click the browser opens
 * elsewhere (a modifier's new tab or window), which leaves this page and its dialogs as they are.
 *
 * Returns what the link's onClick calls with its click and its `to` (an absolute path, as the guide's are).
 */
export function useLinkOverDialogs(): (event: MouseEvent<HTMLAnchorElement>, to: string) => void {
  const panel = useDetailPanel()
  const navigate = useNavigate()
  const location = useLocation()
  return (event, to) => {
    if (panel === null || !panel.dialogOpen) return
    if (event.button !== 0 || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return
    event.preventDefault()
    const replace = createPath(location) === createPath(resolvePath(to, location.pathname))
    panel.closeDialogsForReader(() => navigate(to, { replace }))
  }
}
