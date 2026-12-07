import type { ChartFixture } from './_types'
import { tcTrajectoryOption } from '../../components/comp/compChartOptions'
import { compReview } from '../../testing/compFixtures'
import type { CompEventOut } from '../../types/api'

// Three invented reviews, two of them in 2030: the standard focal in March and an accelerated
// focal in December. tc_after is the base after the review plus the STATED unvested value (it
// already holds the review's grants, so nothing is added on top), which makes each bar's equity
// segment exactly the statement's figure.
export const TC_EVENTS: CompEventOut[] = [
  compReview({
    id: 1,
    label: 'FY30 Focal',
    focal_year: 2029,
    base_effective_date: '2029-03-01',
    current_base: '90000.00',
    new_base: '100000.00',
    unvested_value: '30000.00',
    unvested_equity: '30000.00',
    tc_before: '90000.00',
    tc_after: '130000.00',
  }),
  compReview({
    id: 2,
    label: 'FY31 Focal',
    focal_year: 2030,
    base_effective_date: '2030-03-01',
    current_base: '100000.00',
    new_base: '110000.00',
    unvested_value: '40000.00',
    unvested_equity: '40000.00',
    tc_before: '100000.00',
    tc_after: '150000.00',
  }),
  compReview({
    id: 3,
    label: 'FY32 Accelerated Focal',
    cycle: 'accelerated',
    focal_year: 2030,
    base_effective_date: '2030-12-01',
    current_base: '110000.00',
    new_base: '125000.00',
    unvested_value: '52000.00',
    unvested_equity: '52000.00',
    tc_before: '110000.00',
    tc_after: '177000.00',
  }),
]

const fixture: ChartFixture = {
  name: 'tcTrajectory',
  kind: 'cartesian',
  ariaLabel:
    'Stacked bar chart of base salary and the stated unvested equity value per comp review, with total comp as a line',
  build: () => tcTrajectoryOption(TC_EVENTS),
}
export default fixture
