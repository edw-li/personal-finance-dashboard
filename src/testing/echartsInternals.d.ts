// echarts ships no types beside its lib/ modules. The one internal a test reads: the largest-remainder
// seating echarts' pie runs for a click's `percent` (lib/chart/pie/PieSeries.js), which pins the explain
// dialog's share of a slice no click described (src/charts/selection.test.ts).
declare module 'echarts/lib/util/number.js' {
  export function getPercentSeats(valueList: number[], precision: number): number[]
}
