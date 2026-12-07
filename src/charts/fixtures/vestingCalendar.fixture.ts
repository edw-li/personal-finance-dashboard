import type { ChartFixture } from './_types'
import { vestingChartOption } from '../../components/comp/vestingChartOptions'

// Invented figures (the repository is public).
const grant = (id: number, label: string) => ({
  id,
  label,
  kind: 'refresh' as const,
  focal_year: null,
  shares: 100,
  grant_price: '62.5000',
  first_vest_date: '2029-03-21',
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
  value_at_grant: '6250.00',
  warnings: [],
})

const fixture: ChartFixture = {
  name: 'vestingCalendar',
  kind: 'cartesian',
  ariaLabel: 'Stacked bar chart of vest value per vest date by grant, future dates at today’s quote',
  build: () =>
    vestingChartOption(
      [
        { vest_date: '2029-03-21', grant_id: 1, label: 'FY29 new hire', shares: 100, fmv: '48.0000', value: '4800.00',
          fmv_date: '2029-03-20', is_past: true, moved_from: null },
        { vest_date: '2030-09-18', grant_id: 1, label: 'FY29 new hire', shares: 25, fmv: null, value: null,
          fmv_date: null, is_past: false, moved_from: null },
        { vest_date: '2030-09-18', grant_id: 2, label: 'FY31 Focal grant', shares: 38, fmv: null, value: null,
          fmv_date: null, is_past: false, moved_from: null },
      ],
      [grant(1, 'FY29 new hire'), grant(2, 'FY31 Focal grant')],
      '57.2208',
      { todayIso: '2030-08-21' },
    ),
}
export default fixture
