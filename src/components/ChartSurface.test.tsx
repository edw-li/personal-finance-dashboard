import { useLayoutEffect, useRef } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ChartSurface from './ChartSurface'

afterEach(cleanup)

/** Records whether its element is in the document when its own layout effect runs: what a
 *  chart that measures itself at mount (EChart's width report) depends on. */
function Probe({ onMeasure }: { onMeasure: (connected: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    onMeasure(ref.current?.isConnected ?? false)
  }, [onMeasure])
  return <div ref={ref} data-testid="probe" />
}

describe('ChartSurface', () => {
  // Rendered WITHOUT StrictMode, as production is. StrictMode runs every effect twice in
  // development, and on the second run the surface's own layout effect has already attached
  // the host, which hid this for as long as the host was attached from that effect: in
  // production a chart measured a width of 0 at mount, painted labels fitted to nothing, and
  // the corrected width arrived a few milliseconds into the entrance and cut it short.
  it('has its content in the document before the content’s layout effects run', () => {
    const onMeasure = vi.fn()
    const { getByTestId } = render(
      <ChartSurface title="Performance" expanded={false} onClose={() => {}} span={12}>
        <Probe onMeasure={onMeasure} />
      </ChartSurface>,
    )
    expect(onMeasure).toHaveBeenCalledTimes(1)
    expect(onMeasure).toHaveBeenCalledWith(true)
    // ...and it sits in the page's own slot, not in the expanded dialog.
    expect(getByTestId('probe').closest('.chart-card-slot')).not.toBeNull()
    expect(getByTestId('probe').closest('dialog')).toBeNull()
  })

  it('moves the same content into the dialog on expand and back on collapse', () => {
    const onMeasure = vi.fn()
    const view = (expanded: boolean) => (
      <ChartSurface title="Performance" expanded={expanded} onClose={() => {}} span={12}>
        <Probe onMeasure={onMeasure} />
      </ChartSurface>
    )
    const { getByTestId, rerender } = render(view(false))
    const node = getByTestId('probe')
    rerender(view(true))
    expect(getByTestId('probe')).toBe(node)
    expect(node.closest('dialog.refined-page')).not.toBeNull()
    rerender(view(false))
    expect(getByTestId('probe')).toBe(node)
    expect(node.closest('.chart-card-slot')).not.toBeNull()
  })
})
