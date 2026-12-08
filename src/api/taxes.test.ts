import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cloneBrackets,
  fetchFilingComparison,
  fetchStatusOptions,
  fetchTaxBrackets,
  FILING_STATUSES,
  FILING_STATUS_LABELS,
  jurisdictionLabel,
  patchTaxYear,
  previewTaxInputs,
  putStatusFigures,
  putTaxBrackets,
  putTaxInputs,
} from './taxes'
import type { TaxBracketsOut } from '../types/api'

// ApiError and the token helpers stay real; only the transport is stubbed (importer.test.ts's
// pattern). These pins are the ONE place the filing-status wire contract is written down —
// each was checked against backend/app/api/taxes.py before being pinned here.
vi.mock('./client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./client')>()),
  api: vi.fn(),
  // The status PATCH reads its change batch off the response headers (2026-09-23 spec §W8).
  apiWithHeaders: vi.fn(),
  // The figures PUT goes through the logged reader (2026-12-07 spec §10.2); that reader's own
  // header read is pinned through the real transport in loggedClients.test.ts.
  apiLogged: vi.fn(),
}))
import { api, apiLogged, apiWithHeaders } from './client'

beforeEach(() => vi.clearAllMocks())

describe('filing-status vocabulary', () => {
  it('orders the statuses with single first', () => {
    // 'single' leads because it is the column default, the only status the importer writes,
    // and the source every clone copies FROM.
    expect(FILING_STATUSES).toEqual(['single', 'married_joint', 'married_separate'])
    expect(FILING_STATUS_LABELS.single).toBe('Single')
    expect(FILING_STATUS_LABELS.married_joint).toBe('Married filing jointly')
    expect(FILING_STATUS_LABELS.married_separate).toBe('Married filing separately')
  })

  it('labels the six jurisdictions, and hands an importer-written one back verbatim', () => {
    expect(jurisdictionLabel('social_security')).toBe('Social Security')
    expect(jurisdictionLabel('capital_gains')).toBe('Capital gains')
    // The API only writes six; a GET can still return an importer's extra one.
    expect(jurisdictionLabel('local_city')).toBe('local_city')
  })
})

describe('taxes client', () => {
  it('PATCHes a year filing status and asks for the row back, with its change batch', async () => {
    // PATCH, not PUT: the year row has exactly one mutable field and no auto-create
    // (app/api/taxes.py update_year) — a status is a statement about a year that exists.
    // Change-logged since 2026-09-23 (spec §W8): the batch rides X-Change-Batch, the put-inputs
    // pattern, and is what the page's Undo toast hands to the activity log.
    const row = { year: 2026, notes: null, input_count: 3, bracket_count: 42, filing_status: 'married_joint' as const }
    vi.mocked(apiWithHeaders).mockResolvedValueOnce({
      data: row,
      headers: new Headers({ 'X-Change-Batch': 'batch-7' }),
    })
    const out = await patchTaxYear(2026, { filing_status: 'married_joint' })
    const [path, options] = vi.mocked(apiWithHeaders).mock.calls[0]
    expect(path).toBe('/taxes/years/2026')
    expect(options?.method).toBe('PATCH')
    expect(options?.body).toBe('{"filing_status":"married_joint"}')
    expect(out).toEqual({ year: row, batchId: 'batch-7' })
  })

  it('reads no batch as no Undo', async () => {
    const row = { year: 2026, notes: null, input_count: 3, bracket_count: 42, filing_status: 'single' as const }
    vi.mocked(apiWithHeaders).mockResolvedValueOnce({ data: row, headers: new Headers() })
    expect(await patchTaxYear(2026, { filing_status: 'single' })).toEqual({ year: row, batchId: null })
  })

  it('reads the year’s status options from the server’s own rules', async () => {
    await fetchStatusOptions(2026)
    expect(vi.mocked(api).mock.calls[0][0]).toBe('/taxes/years/2026/status-options')
  })

  it('always names the status on a brackets GET, single included', async () => {
    // The server's default is 'single', NOT the year's own status (get_brackets' docstring),
    // so an omitted param would silently read single's tables under a married year. The
    // argument is required for exactly that reason.
    await fetchTaxBrackets(2026, 'single')
    expect(vi.mocked(api).mock.calls[0][0]).toBe('/taxes/years/2026/brackets?filing_status=single')
  })

  it('names the status when the editor opens another tab', async () => {
    await fetchTaxBrackets(2026, 'married_separate')
    expect(vi.mocked(api).mock.calls[0][0]).toBe(
      '/taxes/years/2026/brackets?filing_status=married_separate',
    )
  })

  it('sends no query and no body at all for a plain clone', async () => {
    // The new-year path clones with no status: the server defaults to 'single', which IS
    // today's behaviour, so its wire must stay byte-identical.
    await cloneBrackets(2026, 2025)
    const [path, options] = vi.mocked(api).mock.calls[0]
    expect(path).toBe('/taxes/years/2026/clone-brackets-from/2025')
    expect(options?.method).toBe('POST')
    expect(options?.body).toBeUndefined()
  })

  it('names the target status in the QUERY when seeding a status tab from the same year', async () => {
    // Same year both sides: the source is always that year's SINGLE tables (design §5.5).
    // A query param, not a body — clone_brackets takes FilingStatusQuery.
    await cloneBrackets(2026, 2026, 'married_joint')
    const [path, options] = vi.mocked(api).mock.calls[0]
    expect(path).toBe('/taxes/years/2026/clone-brackets-from/2026?target_status=married_joint')
    expect(options?.body).toBeUndefined()
  })

  it('carries the status in the brackets PUT body', async () => {
    await putTaxBrackets(2026, {
      filing_status: 'married_joint',
      jurisdictions: { federal: [{ rate: '0.10', threshold: '0.00' }] },
    })
    expect(vi.mocked(api).mock.calls[0][1]?.body).toBe(
      '{"filing_status":"married_joint","jurisdictions":{"federal":[{"rate":"0.10","threshold":"0.00"}]}}',
    )
  })

  it('carries person-qualified rows in the inputs PUT body', async () => {
    await putTaxInputs(2026, {
      values: { qualified_dividends: '100' },
      rows: [{ key: 'annual_salary', person_id: 4, value: '90000' }],
    })
    expect(vi.mocked(api).mock.calls[0][1]?.body).toBe(
      '{"values":{"qualified_dividends":"100"},' +
        '"rows":[{"key":"annual_salary","person_id":4,"value":"90000"}]}',
    )
  })

  it('asks the preview endpoint for the computed totals with the PUT body shape', async () => {
    // POST to a SUB-path of the inputs resource, not the PUT itself: the body is byte-for-byte
    // what a save would send (2026-09-11 spec §1.6), and the only thing separating "what would
    // this be" from "store this" is the URL. Nothing is written, so nothing is echoed back but
    // the nine computed totals.
    await previewTaxInputs(2026, {
      values: { qualified_dividends: '100' },
      rows: [{ key: 'annual_salary', person_id: 4, value: '90000' }],
    })
    const [path, options] = vi.mocked(api).mock.calls[0]
    expect(path).toBe('/taxes/years/2026/inputs/preview')
    expect(options?.method).toBe('POST')
    expect(options?.body).toBe(
      '{"values":{"qualified_dividends":"100"},' +
        '"rows":[{"key":"annual_salary","person_id":4,"value":"90000"}]}',
    )
  })

  it('PUTs one status’ deductions & credits through the logged reader, batch and all', async () => {
    // A sub-resource of the YEAR, not of the brackets: the figures are per (year, status) and live
    // in their own table (2026-12-07 spec §6.1, §10.2). Only the keys named travel, and a null
    // deletes one. The answer is that status' whole BracketsOut, so the editor needs no re-read.
    const echo: TaxBracketsOut = {
      year: 2026,
      filing_status: 'married_separate',
      statuses_with_rows: ['single'],
      jurisdictions: {},
      people: [],
      per_person: [],
      figures: [],
      married_at_year_end: true,
    }
    vi.mocked(apiLogged).mockResolvedValueOnce({ data: echo, batchId: 'batch-9' })
    const out = await putStatusFigures(2026, {
      filing_status: 'married_separate',
      figures: { standard_deduction: '14600', state_exemption_credits: null },
    })
    const [path, options] = vi.mocked(apiLogged).mock.calls[0]
    expect(path).toBe('/taxes/years/2026/figures')
    expect(options?.method).toBe('PUT')
    expect(options?.body).toBe(
      '{"filing_status":"married_separate",' +
        '"figures":{"standard_deduction":"14600","state_exemption_credits":null}}',
    )
    expect(out).toEqual({ data: echo, batchId: 'batch-9' })
  })
})

describe('filing-status comparison client (2026-12-07 filing spec §11.1)', () => {
  it('GETs the year’s comparison by path alone', async () => {
    // Every column is computed server-side from the year's stored inputs, tables and figures, so
    // the request carries nothing but the year — no status, no body.
    vi.mocked(api).mockResolvedValueOnce({ year: 2026 })
    await fetchFilingComparison(2026)
    const [path, options] = vi.mocked(api).mock.calls[0]
    expect(path).toBe('/taxes/years/2026/filing-comparison')
    expect(options).toBeUndefined()
  })
})
