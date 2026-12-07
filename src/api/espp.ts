import { api, apiDeleteLogged, apiLogged } from './client'
import type { Logged } from './client'
import type {
  EsppLotCreate,
  EsppLotOut,
  EsppLotsResponse,
  EsppLotUpdate,
  EsppModelerOut,
  EsppOfferingCreate,
  EsppOfferingOut,
  EsppOfferingUpdate,
  EsppPeriodCreate,
  EsppPeriodOut,
  EsppPeriodUpdate,
} from '../types/api'

// --- lots ---

// Lots arrive ordered by (purchase_date, id).
export function fetchLots(): Promise<EsppLotsResponse> {
  return api<EsppLotsResponse>('/espp/lots')
}

// purchase_date is the natural key: a duplicate is a 409.
export function createLot(body: EsppLotCreate): Promise<EsppLotOut> {
  return api<EsppLotOut>('/espp/lots', { method: 'POST', body: JSON.stringify(body) })
}

// `purchase_price: null` re-derives the 85% default; every other null is a no-op except
// the sold pair and notes, which clear (see EsppLotUpdate).
export function updateLot(id: number, body: EsppLotUpdate): Promise<EsppLotOut> {
  return api<EsppLotOut>(`/espp/lots/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
}

// updateLot plus the change batch it recorded (2026-12-06 spec §2, §4): the lot checks' one-click
// fixes ("Use <date>", "Use close") toast an Undo for exactly that batch.
export function updateLotLogged(id: number, body: EsppLotUpdate): Promise<Logged<EsppLotOut>> {
  return apiLogged<EsppLotOut>(`/espp/lots/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
}

// Logged (2026-09-25 polish spec §6.1): the answer names the batch an Undo reverts, null when
// nothing was recorded.
export function deleteLot(id: number): Promise<{ batchId: string | null }> {
  return apiDeleteLogged(`/espp/lots/${id}`)
}

// --- offerings ---

// Offerings arrive ascending by offering_start — the resolution order.
export function fetchOfferings(): Promise<EsppOfferingOut[]> {
  return api<EsppOfferingOut[]>('/espp/offerings')
}

// offering_start is the natural key: a duplicate is a 409.
export function createOffering(body: EsppOfferingCreate): Promise<EsppOfferingOut> {
  return api<EsppOfferingOut>('/espp/offerings', { method: 'POST', body: JSON.stringify(body) })
}

export function updateOffering(id: number, body: EsppOfferingUpdate): Promise<EsppOfferingOut> {
  return api<EsppOfferingOut>(`/espp/offerings/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })
}

// updateOffering plus its batch (2026-12-06 spec §3): the offering checks' fixes toast an Undo.
export function updateOfferingLogged(
  id: number,
  body: EsppOfferingUpdate,
): Promise<Logged<EsppOfferingOut>> {
  return apiLogged<EsppOfferingOut>(`/espp/offerings/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })
}

export function deleteOffering(id: number): Promise<{ batchId: string | null }> {
  return apiDeleteLogged(`/espp/offerings/${id}`)
}

// --- periods ---
// The modeler payload is still the period EDITOR's list (stored rows and derived slot-fillers
// together). The plain list serves one reader: each stored period's paycheck-rate check
// (2026-12-06 spec §7, profile_pct / rate_warning), which the modeler rows do not carry.

export function fetchPeriods(): Promise<EsppPeriodOut[]> {
  return api<EsppPeriodOut[]>('/espp/periods')
}

// label is the natural key: a duplicate is a 409.
export function createPeriod(body: EsppPeriodCreate): Promise<EsppPeriodOut> {
  return api<EsppPeriodOut>('/espp/periods', { method: 'POST', body: JSON.stringify(body) })
}

export function updatePeriod(id: number, body: EsppPeriodUpdate): Promise<EsppPeriodOut> {
  return api<EsppPeriodOut>(`/espp/periods/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
}

// updatePeriod plus the change batch it recorded (contract C2): the comp review follow-up chip
// moves a period's eligible pay from outside the ESPP page, so its toast needs the batch for an Undo.
export function updatePeriodLogged(id: number, body: EsppPeriodUpdate): Promise<Logged<EsppPeriodOut>> {
  return apiLogged<EsppPeriodOut>(`/espp/periods/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
}

// A period's "Reset" (the row goes back to its derived values) — logged like the other deletes.
export function deletePeriod(id: number): Promise<{ batchId: string | null }> {
  return apiDeleteLogged(`/espp/periods/${id}`)
}

// --- modeler ---

// The knobs are OVERRIDES, and blank is the smart default (2026-12-06 spec §6).
// - Leave subscription_price out: every purchase is priced from the offering covering its purchase
//   date, falling back to the ticker's latest quote where none does.
// - Leave purchase_fmv out: each purchase takes its recorded lot's FMV, else its purchase-day close,
//   else — for one still ahead — the latest quote. A typed FMV moves only the purchases still ahead.
// - `year` selects the calendar year by period_end and defaults to the current one. An empty year is
//   a full derived plan, never a 404.
// - `assumeReset` asks for spec §5's what-if: the plan's reset rule, priced.
export interface ModelerParams {
  subscriptionPrice?: string
  purchaseFmv?: string
  carryForward?: string
  year?: number
  assumeReset?: boolean
}

// 422 when neither an override nor a live quote for the espp ticker can price a row (a
// clean seed with no offerings and no quote).
export function fetchModeler(params: ModelerParams = {}): Promise<EsppModelerOut> {
  const query = new URLSearchParams()
  // A blanked controlled input arrives as '' — treat it as absent, or the server 422s
  // on Decimal('') instead of resolving the blank knob's smart default.
  if (params.subscriptionPrice) query.set('subscription_price', params.subscriptionPrice)
  if (params.purchaseFmv) query.set('purchase_fmv', params.purchaseFmv)
  if (params.carryForward) query.set('carry_forward', params.carryForward)
  if (params.year !== undefined) query.set('year', String(params.year))
  // Only when ticked: an unticked run's URL stays byte-identical to the pre-batch one.
  if (params.assumeReset) query.set('assume_reset', 'true')
  const qs = query.toString()
  return api<EsppModelerOut>(`/espp/modeler${qs ? `?${qs}` : ''}`)
}
