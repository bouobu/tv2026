/**
 * For something asked now and shown when the answer comes: only the last one asked is still
 * wanted, and none is once the person has gone elsewhere.
 */
export interface LatestOnly {
  /** Asks: the answer is wanted for as long as the function returned says true. */
  ask: () => () => boolean
  /** Gone elsewhere: whatever is still awaited is no longer wanted. */
  drop: () => void
}

export function latestOnly(): LatestOnly {
  let turn = 0
  return {
    ask: () => {
      const mine = ++turn
      return () => mine === turn
    },
    drop: () => {
      turn++
    }
  }
}
