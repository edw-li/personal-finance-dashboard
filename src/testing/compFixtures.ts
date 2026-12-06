// Comp fixtures shared by the chart builder, the reviews panel, the statement form and the page
// tests (2026-12-06 comp review statements). Every figure is INVENTED: the repository is public,
// and a test needs numbers whose arithmetic it can show, never anyone's real pay.
import type { CompEventOut } from '../types/api'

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
