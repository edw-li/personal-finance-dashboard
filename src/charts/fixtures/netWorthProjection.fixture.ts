import type { ChartFixture } from './_types'
import { NET_WORTH_PROJECTION_SERIES, netWorthProjectionOption } from '../../components/projection/projectionChartOptions'

const fixture: ChartFixture = {
  name: 'netWorthProjection',
  kind: 'cartesian',
  // Only the reference extension beyond the last recorded month is dashed.
  dashed: [NET_WORTH_PROJECTION_SERIES[1]],
  ariaLabel: 'Net worth history with a fitted trend extended forward, on a log scale',
  build: () =>
    netWorthProjectionOption(
      // The last snapshot recorded early (2026-09-23 spec §R8): its dot goes hollow, and the
      // conformance rules read the hollow style too.
      {
        months: ['2026-06-01', '2026-07-01', '2026-08-01'],
        net_worth: ['100000.00', '101000.00', '102010.00'],
        provisional: [false, false, true],
        recorded_on: ['2026-06-01', '2026-07-01', '2026-07-22'],
      },
      { valueAt: (iso) => (iso === '2026-06-01' ? 100000 : 123456) },
      '2026-08-01',
      1,
    ),
}
export default fixture
