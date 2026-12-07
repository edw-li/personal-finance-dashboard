// Comp fixtures shared by the chart builder, the reviews panel, the statement form and the page
// tests (2026-12-06 comp review statements). Every figure is INVENTED: the repository is public,
// and a test needs numbers whose arithmetic it can show, never anyone's real pay.
import type { CompEventOut, RsuGrantOut } from '../types/api'

/** A comp review as GET /comp/events returns it. Everything not given is empty: no statement
 *  facts, no computed deltas, no checks, and the two totals that are never null at zero. */
export function compReview(over: Partial<CompEventOut> & Pick<CompEventOut, 'id'>): CompEventOut {
  return {
    label: `Review ${over.id}`,
    cycle: 'standard',
    level: null,
    focal_year: 2030,
    base_effective_date: null,
    grant_date: null,
    current_base: '0.00',
    new_base: null,
    unvested_rsus: null,
    unvested_value: null,
    unvested_as_of: null,
    refresh_rsus: null,
    grant_price: null,
    split_factor: 1,
    stated_annual_pay: null,
    notes: null,
    base_delta: null,
    base_delta_pct: null,
    unvested_equity: null,
    unvested_before: null,
    equity_delta: null,
    equity_delta_pct: null,
    annual_pay: '0.00',
    annual_pay_status: null,
    tc_before: '0.00',
    tc_after: '0.00',
    grant_ids: [],
    rsu_checks: [],
    unvested_check: null,
    ...over,
  }
}

/** An RSU grant as the vesting schedule carries it: a four-year quarterly focal grant of 100
 *  shares at $100, unlinked and undated, unless told otherwise. */
export function rsuGrant(over: Partial<RsuGrantOut> & Pick<RsuGrantOut, 'id'>): RsuGrantOut {
  return {
    kind: 'refresh',
    label: `Grant ${over.id}`,
    focal_year: null,
    shares: 100,
    grant_price: '100.0000',
    first_vest_date: '2030-06-19',
    cliff_pct: '0.0625',
    step_pct: '0.0625',
    vest_quantum: 1,
    notes: null,
    grant_date: null,
    grant_value: null,
    award_id: null,
    comp_event_id: null,
    vest_count: 16,
    vested_shares: 0,
    unvested_shares: 100,
    pending: false,
    value_at_grant: '10000.00',
    warnings: [],
    ...over,
  }
}
