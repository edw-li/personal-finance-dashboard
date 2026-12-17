import { useRef, useState } from 'react'

/**
 * Saved on change, one save on the wire per row with the latest choice winning (FillsControl's and
 * the logins table's rule, for the Spending card's rows): a closed select on Windows fires change on
 * every arrow key and typed letter, and a box can be pressed three times before the first answer
 * comes. While a row saves, what it shows is the reader's latest choice; a choice made meanwhile
 * waits, and is sent when the answer is in only if the server does not already hold it.
 *
 * `send` saves one value and resolves to the value the server holds afterwards — its answer, or on a
 * refusal what it held before — and never rejects.
 */
export function useLatestSave<V>() {
  const [shown, setShown] = useState<ReadonlyMap<string, V>>(() => new Map())
  const inFlight = useRef(new Set<string>())
  const waiting = useRef(new Map<string, V>())

  const settle = (key: string) =>
    setShown((current) => {
      const next = new Map(current)
      next.delete(key)
      return next
    })

  const run = (key: string, value: V, send: (value: V) => Promise<V>) => {
    inFlight.current.add(key)
    void send(value).then((held) => {
      inFlight.current.delete(key)
      const next = waiting.current.get(key)
      waiting.current.delete(key)
      if (next !== undefined && next !== held) {
        run(key, next, send)
        return
      }
      // Done: the row shows what the server holds again (its owner has the answer by now).
      settle(key)
    })
  }

  /** The reader chose `value` for row `key`. `unchanged`: the server already holds it and no save is
   *  needed (a row that must be saved even unchanged passes false). */
  const choose = (key: string, value: V, send: (value: V) => Promise<V>, unchanged: boolean) => {
    setShown((current) => new Map(current).set(key, value))
    if (inFlight.current.has(key)) {
      waiting.current.set(key, value)
      return
    }
    if (unchanged) {
      settle(key)
      return
    }
    run(key, value, send)
  }

  return { shown: (key: string): V | undefined => shown.get(key), choose }
}
