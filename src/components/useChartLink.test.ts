import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { EChartsInstance } from './EChart'
import { useChartLink } from './useChartLink'

afterEach(cleanup)

it('restores a keyboard preview after chart hover and clears it on scope change', () => {
  const { result, rerender } = renderHook((scope: string) => useChartLink<number>(scope), { initialProps: 'Nov' })
  const dispatchAction = vi.fn()
  result.current.instanceRef.current = { dispatchAction } as unknown as EChartsInstance
  const mark = { seriesIndex: 2, dataIndex: 11 }
  act(() => result.current.row(2, mark).onFocus())
  expect(result.current.row(2)['data-related']).toBe(true)
  expect(dispatchAction).toHaveBeenLastCalledWith({ ...mark, type: 'highlight', escapeConnect: true })
  act(() => result.current.fromChart(0))
  expect(result.current.active).toBe(0)
  expect(dispatchAction).toHaveBeenLastCalledWith({ ...mark, type: 'downplay', escapeConnect: true })
  act(() => result.current.clearChart())
  expect(result.current.active).toBe(2)
  rerender('Dec')
  expect(result.current.active).toBeNull()
  expect(dispatchAction.mock.calls.map(([action]) => action.type)).toEqual(['highlight', 'downplay', 'highlight', 'downplay'])
})

it('clears a row preview even if the chart was closed while the pointer was inside', () => {
  const { result } = renderHook(() => useChartLink<string>('allocation'))
  const dispatchAction = vi.fn()
  const isDisposed = vi.fn(() => false)
  result.current.instanceRef.current = { dispatchAction, isDisposed } as unknown as EChartsInstance
  const row = result.current.row('stock', { seriesIndex: 0, dataIndex: [0, 2] })
  act(row.onMouseEnter)
  isDisposed.mockReturnValue(true)
  act(row.onMouseLeave)
  expect(result.current.active).toBeNull()
  expect(dispatchAction).toHaveBeenCalledTimes(1)
})
