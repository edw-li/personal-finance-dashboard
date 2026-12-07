import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACME_WATCH } from '../../testing/esppPolicyFixtures'
import ResetWatchBanner from './ResetWatchBanner'

afterEach(cleanup)

describe('ResetWatchBanner (2026-12-06 spec §5)', () => {
  it('names the next purchase at risk and offers one reset offering per past purchase', () => {
    const onAdd = vi.fn()
    render(<ResetWatchBanner ticker="ACME" watch={ACME_WATCH} onAdd={onAdd} />)
    const card = screen.getByRole('region', { name: 'Price reset watch' })
    // The quote crosses the wire at its column's 4dp ('92.1000'); the banner prints money.
    expect(within(card).getByText(/is below your \$104\.50 subscription price/).textContent).toBe(
      "ACME $92.10 is below your $104.50 subscription price. If the Feb 27, 2032 purchase closes below it, the plan's reset rule may move you to the next offering — check your plan's price-reset page.",
    )
    expect(within(card).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'The Feb 28, 2031 purchase closed below its subscription price. If your plan reset you, the next offering starts Mar 3, 2031 at $97.40. Add reset offering',
      'The Aug 29, 2031 purchase closed below its subscription price. If your plan reset you, the next offering starts Sep 2, 2031 at $95.10. Add reset offering',
    ])
    fireEvent.click(within(card).getByRole('button', { name: 'Add reset offering starting Sep 2, 2031' }))
    expect(onAdd).toHaveBeenCalledWith(ACME_WATCH.suggested_offerings[1])
  })

  it('drops the price clause when the history has no close for the suggested day', () => {
    render(
      <ResetWatchBanner
        ticker="ACME"
        watch={{
          below_subscription: null,
          suggested_offerings: [{ ...ACME_WATCH.suggested_offerings[0], subscription_price: null }],
        }}
        onAdd={vi.fn()}
      />,
    )
    expect(screen.getByRole('listitem').textContent).toBe(
      'The Feb 28, 2031 purchase closed below its subscription price. If your plan reset you, the next offering starts Mar 3, 2031. Add reset offering',
    )
  })

  it('renders nothing when there is nothing to watch', () => {
    const { container } = render(
      <ResetWatchBanner ticker="ACME" watch={{ below_subscription: null, suggested_offerings: [] }} onAdd={vi.fn()} />,
    )
    expect(container.innerHTML).toBe('')
  })

  it("says in its hint that the rule is the plan's, and that the card never writes", () => {
    render(<ResetWatchBanner ticker="ACME" watch={ACME_WATCH} onAdd={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /^About Your plan's reset rule/ }))
    expect(screen.getByRole('tooltip').textContent).toContain('it never changes your offerings')
  })
})
