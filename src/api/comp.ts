import { api, apiDeleteLogged, apiLogged, apiReadOnly } from './client'
import type { Logged } from './client'
import type {
  CompEventCreate,
  CompEventOut,
  CompEventUpdate,
  ReviewCreatedOut,
  ReviewFollowUpsOut,
  ReviewIn,
  ReviewPreviewOut,
  RsuGrantCreate,
  RsuGrantOut,
  RsuGrantUpdate,
  VestDateExceptionCreate,
  VestDateExceptionOut,
  VestDateExceptionUpdate,
  VestingScheduleOut,
} from '../types/api'

// --- comp reviews ---

// Ordered by effective date (then focal year, then id) — the page reads as a trajectory.
export function fetchEvents(): Promise<CompEventOut[]> {
  return api<CompEventOut[]>('/comp/events')
}

// label is the natural key: a taken name is a 409. Two reviews may share a focal year (an
// accelerated focal beside that year's standard one).
export function createEvent(body: CompEventCreate): Promise<CompEventOut> {
  return api<CompEventOut>('/comp/events', { method: 'POST', body: JSON.stringify(body) })
}

// Explicit nulls CLEAR the nullable columns here (see CompEventUpdate).
export function updateEvent(id: number, body: CompEventUpdate): Promise<CompEventOut> {
  return api<CompEventOut>(`/comp/events/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
}

// Logged (2026-09-25 polish spec §6.1): the answer names the batch an Undo reverts. The review's
// grants stay — their link is nulled in the same batch, so the Undo restores the link too.
export function deleteEvent(id: number): Promise<{ batchId: string | null }> {
  return apiDeleteLogged(`/comp/events/${id}`)
}

// Read-only: computes the checks a save would show, writes nothing. A conflict (a taken name or
// award ID) comes back in `problems`, never as a 409; a malformed body is still a 422.
//
// It rides apiReadOnly, not api(): api() drops seven snapshot families on ANY non-GET, and this
// POST runs on every pause in typing — each would cost every other page its instant paint.
// apiReadOnly cannot carry a signal (and client.ts is not this lane's to change), so the signal is
// honoured at this boundary instead: an answer that lands after its request was aborted is thrown
// away as an AbortError, exactly what a cancelled fetch would have thrown. The request itself runs
// to completion server-side, which for a computation that stores nothing costs nothing.
export async function previewReview(body: ReviewIn, signal?: AbortSignal): Promise<ReviewPreviewOut> {
  if (signal?.aborted) throw aborted()
  const preview = await apiReadOnly<ReviewPreviewOut>('/comp/reviews/preview', body)
  if (signal?.aborted) throw aborted()
  return preview
}

// The error a cancelled fetch rejects with — what every caller's AbortError branch already reads.
function aborted(): DOMException {
  return new DOMException('The preview was superseded', 'AbortError')
}

// One batch for the review and every grant it carries: the batch id is the toast's Undo.
export function createReview(body: ReviewIn): Promise<Logged<ReviewCreatedOut>> {
  return apiLogged<ReviewCreatedOut>('/comp/reviews', { method: 'POST', body: JSON.stringify(body) })
}

// What a saved review implies elsewhere — the paycheck profile, ESPP eligible pay and the tax
// year to revisit. Read-only; applying each goes through that page's own logged write.
export function fetchFollowUps(eventId: number): Promise<ReviewFollowUpsOut> {
  return api<ReviewFollowUpsOut>(`/comp/events/${eventId}/follow-ups`)
}

// --- RSU grants + the vesting schedule ---

// The whole Comp card set in one read-only payload: grants, every vest, the tiles, the
// seed prefills and both warning lists. No domain 4xx — the price chain degrades to nulls
// plus warnings rather than raising (a network or auth failure still rejects, like any other
// call here) — so reload this after ANY grant write rather than patching state locally.
export function fetchVestingSchedule(): Promise<VestingScheduleOut> {
  return api<VestingScheduleOut>('/comp/vesting-schedule')
}

// label is the natural key here (not focal_year): a duplicate — after trimming — is a 409, and
// so is an award ID already on another grant.
export function createRsuGrant(body: RsuGrantCreate): Promise<RsuGrantOut> {
  return api<RsuGrantOut>('/comp/rsu-grants', { method: 'POST', body: JSON.stringify(body) })
}

// The null semantics travel with the type (see RsuGrantUpdate).
export function updateRsuGrant(id: number, body: RsuGrantUpdate): Promise<RsuGrantOut> {
  return api<RsuGrantOut>(`/comp/rsu-grants/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
}

export function deleteRsuGrant(id: number): Promise<{ batchId: string | null }> {
  return apiDeleteLogged(`/comp/rsu-grants/${id}`)
}

// --- company vest-date exceptions (2026-12-06 spec §2.4) ---
// One row moves EVERY grant's tranche on a grid day the company moved, so the schedule must be
// reloaded after any write here.

// Ascending by scheduled_date.
export function fetchVestExceptions(): Promise<VestDateExceptionOut[]> {
  return api<VestDateExceptionOut[]>('/comp/vest-date-exceptions')
}

// scheduled_date must be a company vest day (422 otherwise) and is unique (409).
export function createVestException(
  body: VestDateExceptionCreate,
): Promise<Logged<VestDateExceptionOut>> {
  return apiLogged<VestDateExceptionOut>('/comp/vest-date-exceptions', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function updateVestException(
  id: number,
  body: VestDateExceptionUpdate,
): Promise<VestDateExceptionOut> {
  return api<VestDateExceptionOut>(`/comp/vest-date-exceptions/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })
}

export function deleteVestException(id: number): Promise<{ batchId: string | null }> {
  return apiDeleteLogged(`/comp/vest-date-exceptions/${id}`)
}
