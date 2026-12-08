import { api, apiLogged, apiWithHeaders } from './client'
import type { Logged } from './client'
import type {
  DerivedPreviewOut,
  FilingComparison,
  FilingStatus,
  StatusFiguresUpdate,
  TaxBracketsCloneOut,
  TaxBracketsOut,
  TaxBracketsUpdate,
  TaxInputsOut,
  TaxInputsUpdate,
  TaxStatusOptions,
  TaxSummariesOut,
  TaxSummaryOut,
  TaxYearOut,
  TaxYearUpdate,
  WithholdingOut,
} from '../types/api'

// Render order for the brackets editor, mirroring backend `app/tax_keys.py`. The GET
// returns a Record rather than these six fixed keys — an importer-written extra
// jurisdiction survives a read — so a consumer renders these in order and appends
// whatever else came back rather than indexing blindly. (Note: filtering the extras via
// JURISDICTIONS.includes(k) needs a cast for a plain-string k — the readonly tuple's
// includes() takes the literal union; see MonthlyUpdatePage for the house cast.)
export const JURISDICTIONS = [
  'federal',
  'state',
  'medicare',
  'social_security',
  'disability',
  'capital_gains',
] as const

export type Jurisdiction = (typeof JURISDICTIONS)[number]

// The two a PERSON may carry their own table for, mirroring backend `tax_keys.py`'s
// PER_WORKER_JURISDICTIONS: Social Security and SDI are per-worker taxes, so one earner can
// sit on an employer's voluntary plan (or in a job exempt from Social Security) while
// everyone else on the return walks the year's default. Typed `readonly string[]` rather
// than an `as const` tuple: today's one caller hands it a literal `Jurisdiction`, which
// either shape accepts — but a tuple's `.includes()` narrows its argument to those two
// names, so a caller holding a jurisdiction that arrived off the wire would need the house
// cast the editor makes against JURISDICTIONS above (`name as Jurisdiction`). None does.
export const PER_WORKER_JURISDICTIONS: readonly string[] = ['social_security', 'disability']

// The human name of a jurisdiction, kept HERE rather than in the editor that used to own it:
// the summary panel's missing-tables call-to-action names the same tables, and two copies
// could drift into telling the user to open a card that is headed something else.
export const JURISDICTION_LABELS: Record<string, string> = {
  federal: 'Federal',
  state: 'State',
  medicare: 'Medicare',
  social_security: 'Social Security',
  disability: 'Disability',
  capital_gains: 'Capital gains',
}

// An importer-written jurisdiction has no label of ours: it comes back verbatim rather than
// being humanized into something the database does not call it.
export function jurisdictionLabel(name: string): string {
  return JURISDICTION_LABELS[name] ?? name
}

// Tab and selector order. 'single' leads because it is the column's NOT NULL default, the
// only status the importer writes, and the source every clone copies FROM.
export const FILING_STATUSES = ['single', 'married_joint', 'married_separate'] as const

export const FILING_STATUS_LABELS: Record<FilingStatus, string> = {
  single: 'Single',
  married_joint: 'Married filing jointly',
  married_separate: 'Married filing separately',
}

export function fetchTaxYears(): Promise<TaxYearOut[]> {
  return api<TaxYearOut[]>('/taxes/years')
}

// The year row's one mutable field. Everything the engine reads moves with it — bracket
// tables are stored per (jurisdiction, status), the inputs grow a second person column, and
// the summary is computed against the status-selected tables — so the caller reloads all
// three of the year's payloads once this resolves. PATCH, and no auto-create: a status is a
// statement ABOUT a year that must already exist (404 otherwise). Change-logged since
// 2026-09-23 spec §W8: the batch id rides `X-Change-Batch` (null when nothing changed), which
// is what the page's Undo toast undoes.
export async function patchTaxYear(
  year: number,
  body: TaxYearUpdate,
): Promise<{ year: TaxYearOut; batchId: string | null }> {
  const { data, headers } = await apiWithHeaders<TaxYearOut>(`/taxes/years/${year}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })
  return { year: data, batchId: headers.get('X-Change-Batch') }
}

// What each filing status would mean for the year (2026-09-23 spec §W8): whose rows count on
// the return and which tables the engine would refuse it without — the server's own rules,
// read when the Change… dialog opens.
export function fetchStatusOptions(year: number): Promise<TaxStatusOptions> {
  return api<TaxStatusOptions>(`/taxes/years/${year}/status-options`)
}

export function fetchTaxInputs(year: number): Promise<TaxInputsOut> {
  return api<TaxInputsOut>(`/taxes/years/${year}/inputs`)
}

// Bulk upsert of the keys in the body only; keys left out are untouched, a null value
// unsets that input. Echoes the whole year back (with fresh suggestions). Both PUTs
// auto-create the tax_years row (1900..2100) — that IS the "new year" affordance.
export function putTaxInputs(year: number, body: TaxInputsUpdate): Promise<TaxInputsOut> {
  return api<TaxInputsOut>(`/taxes/years/${year}/inputs`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

/** putTaxInputs' twin for the two applies — What-if "Apply N overrides" and Vest "Apply" (2026-09-25
 *  polish spec §6.2): the same PUT, answered with the change batch their Undo toast reverts. The
 *  Inputs form keeps the original: a form save is reachable from Activity. */
export function putTaxInputsLogged(year: number, body: TaxInputsUpdate): Promise<Logged<TaxInputsOut>> {
  return apiLogged<TaxInputsOut>(`/taxes/years/${year}/inputs`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

// What the nine derived totals WOULD be if this body were saved (2026-09-11 spec §1.6). The
// body is the PUT's own shape, so the form can hand over its current cells verbatim; the
// server overlays them on the stored rows in memory and runs the same assembly the GET does.
// No write, no ChangeBatch, no change-log entry — which is why this is a POST to a sub-path
// rather than a flag on the PUT. The house rule holds: the browser never recomputes an engine
// figure, it asks for one.
export function previewTaxInputs(year: number, body: TaxInputsUpdate): Promise<DerivedPreviewOut> {
  return api<DerivedPreviewOut>(`/taxes/years/${year}/inputs/preview`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

// The tables of ONE filing status. The status is REQUIRED because the server's own default
// is 'single' rather than the year's status (get_brackets: "the answer must depend on the
// request, not on a setting the user is mid-way through changing") — so a caller that left
// it off would read a single filer's tables under a married year and never be told.
export function fetchTaxBrackets(
  year: number,
  filingStatus: FilingStatus,
): Promise<TaxBracketsOut> {
  return api<TaxBracketsOut>(`/taxes/years/${year}/brackets?filing_status=${filingStatus}`)
}

// Full replace per jurisdiction present in the body; the server renumbers bracket_index.
export function putTaxBrackets(year: number, body: TaxBracketsUpdate): Promise<TaxBracketsOut> {
  return api<TaxBracketsOut>(`/taxes/years/${year}/brackets`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

// Seeds an EMPTY (year, status) from an existing year's SINGLE tables: 404 when the source
// has none, 409 when the target already has some (clear it with an empty PUT first — never
// a merge). Two callers: the new-year form, which names no status and gets the server's
// 'single' default — the query is omitted entirely so that wire is byte-identical to what it
// was before statuses existed — and the brackets editor's empty-tab button, which seeds a
// married status from the SAME year's single tables (source year === target year). The source's
// Single deductions & credits come along into a target that has none (2026-12-07 spec §10.3);
// `review_flags.figures` says how far to trust them.
export function cloneBrackets(
  year: number,
  sourceYear: number,
  targetStatus?: FilingStatus,
): Promise<TaxBracketsCloneOut> {
  const query = targetStatus === undefined ? '' : `?target_status=${targetStatus}`
  return api<TaxBracketsCloneOut>(
    `/taxes/years/${year}/clone-brackets-from/${sourceYear}${query}`,
    { method: 'POST' },
  )
}

// One status' deductions & credits (2026-12-07 filing-status spec §10.2): only the keys named
// are written, and null deletes one. Change-logged like the inputs PUT, so the batch rides
// X-Change-Batch for the card's Undo; the answer is that status' whole BracketsOut, figures
// included, so the editor adopts it without a second read.
export function putStatusFigures(
  year: number,
  body: StatusFiguresUpdate,
): Promise<Logged<TaxBracketsOut>> {
  return apiLogged<TaxBracketsOut>(`/taxes/years/${year}/figures`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

export function fetchTaxSummary(year: number): Promise<TaxSummaryOut> {
  return api<TaxSummaryOut>(`/taxes/years/${year}/summary`)
}

// The year priced under every status it can use (2026-12-07 filing-status spec §11): the
// Filing status view's feed, and the Summary's one-line note. A 404 for an unknown year; it never
// refuses stored data — a column it cannot compute says what it is missing instead.
export function fetchFilingComparison(year: number): Promise<FilingComparison> {
  return api<FilingComparison>(`/taxes/years/${year}/filing-comparison`)
}

// The trend feed: one summary per year that has at least one stored input.
export function fetchAllTaxSummaries(): Promise<TaxSummariesOut> {
  return api<TaxSummariesOut>('/taxes/summary')
}

// The "Will I owe?" tracker: the year's liability against an estimate of what will actually
// be withheld. CURRENT YEAR ONLY — any other year is a 422 (a settled year may well be
// stored and summarizable, and this card still cannot be drawn for it) — and a 404 when the
// current year has no stored row at all.
export function fetchWithholding(year: number): Promise<WithholdingOut> {
  return api<WithholdingOut>(`/taxes/years/${year}/withholding`)
}

// 204, and the year's inputs + brackets go with it (both child FKs cascade).
export function deleteTaxYear(year: number): Promise<void> {
  return api<void>(`/taxes/years/${year}`, { method: 'DELETE' })
}
