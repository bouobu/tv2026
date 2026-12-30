/**
 * « Appareils de la maison » — how often things are told: many changes in a row are one
 * thing to say, to the screens as to the household.
 */

export interface Gathered {
  /** Something changed: told once, shortly, however many times this is called meanwhile. */
  call(): void
  /** Nothing more is told. */
  cancel(): void
}

/**
 * A device sends its records by the hundreds, each one changing a row: the screens are
 * told once per burst (`ms` after its first change), not once per record.
 */
export function gathered(tell: () => void, ms: number): Gathered {
  let timer: NodeJS.Timeout | null = null
  return {
    call(): void {
      if (timer) return
      timer = setTimeout(() => {
        timer = null
        tell()
      }, ms)
      timer.unref?.()
    },
    cancel(): void {
      if (timer) clearTimeout(timer)
      timer = null
    }
  }
}

export interface Paced extends Gathered {
  /** Told at once (a gesture of the person); what was waiting is told by this too. */
  now(): void
}

/**
 * The player saves its position every few seconds: `tell` runs at the first save, then
 * once per `ms` at most, and once more after the last save (where the person stopped).
 */
export function paced(tell: () => void, ms: number, clock: () => number = Date.now): Paced {
  let told = -Infinity
  let timer: NodeJS.Timeout | null = null
  const stop = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
  }
  return {
    call(): void {
      if (timer) return
      timer = setTimeout(
        () => {
          timer = null
          told = clock()
          tell()
        },
        // Never longer than `ms`, whatever the clock was set back to meanwhile.
        Math.min(ms, Math.max(0, told + ms - clock()))
      )
      timer.unref?.()
    },
    now(): void {
      stop()
      told = clock()
      tell()
    },
    cancel: stop
  }
}
