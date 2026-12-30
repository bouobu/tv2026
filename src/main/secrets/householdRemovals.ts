/**
 * « Appareils de la maison » — what the person removed on this PC, by a gesture of the app.
 *
 * A provider or a setting that the household has and that is no longer found here is told
 * to every device as removed, and on the Android ones a provider takes with it what was
 * being watched, « Ma liste », the favourite channels and the reminders. So "no longer
 * found" is not enough: a file deleted by hand, by a cleaner or by a partial restore reads
 * the same. Only what a gesture noted here leaves as removed; anything else that is missing
 * keeps this PC silent about that kind (see `SyncSource.removed`).
 *
 * Nothing secret: provider identities (a hash) and setting names. Losing this file is safe:
 * with no note, nothing leaves as removed.
 */

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'

/**
 * For each kind, each key removed and when (ms). The date matters: this file can be older
 * than what the household holds (the user folder restored from a backup made between a
 * removal and the item's return). A note counts only against a record older than it.
 */
type Notes = Record<string, Record<string, number>>

function notesPath(): string {
  return join(app.getPath('userData'), 'household-removed.json')
}

function read(): Notes {
  try {
    const path = notesPath()
    if (!existsSync(path)) return {}
    const file: unknown = JSON.parse(readFileSync(path, 'utf-8'))
    if (typeof file !== 'object' || file === null || Array.isArray(file)) return {}
    const out: Notes = {}
    for (const [type, keys] of Object.entries(file)) {
      // Anything else (a list without dates, a damaged entry) is no note.
      if (typeof keys !== 'object' || keys === null || Array.isArray(keys)) continue
      const dated: Record<string, number> = {}
      for (const [key, at] of Object.entries(keys)) {
        if (typeof at === 'number' && Number.isFinite(at)) dated[key] = at
      }
      out[type] = dated
    }
    return out
  } catch {
    return {}
  }
}

let held: ((type: string, key: string) => number | null) | null = null

/**
 * How this module learns the date of the record the household holds for a key (null: none
 * held). Given by the household service while it runs.
 */
export function onRemovalDated(fn: ((type: string, key: string) => number | null) | null): void {
  held = fn
}

function heldAt(type: string, key: string): number {
  try {
    const at = held?.(type, key) ?? null
    return at !== null && Number.isSafeInteger(at) ? at : 0
  } catch {
    return 0
  }
}

function write(notes: Notes): void {
  const path = notesPath()
  const beside = `${path}.tmp`
  writeFileSync(beside, JSON.stringify(notes), { encoding: 'utf-8', mode: 0o600 })
  renameSync(beside, path)
}

/** The person removed `key` (a provider identity, a setting name) here. */
export function noteRemoved(type: string, key: string, now: number = Date.now()): void {
  try {
    const notes = read()
    // Removed again: the date is that of the last gesture. And a gesture made now comes
    // after the record held now, whatever the clock of the device that dated that record.
    notes[type] = { ...notes[type], [key]: Math.max(now, heldAt(type, key) + 1) }
    write(notes)
  } catch {
    // Not noted: the removal then stays on this PC until it can be (never the reverse).
  }
}

/**
 * True when a gesture removed `key` here after `since`, the date of the record the
 * household holds for it. A note that is not later says nothing about that record.
 */
export function wasRemoved(type: string, key: string, since: number): boolean {
  const at = read()[type]?.[key]
  return at !== undefined && at > since
}

/** It is here (again): an old note must not let a later disappearance pass for a removal. */
export function forgetRemoved(type: string, present: Iterable<string>): void {
  try {
    const notes = read()
    const keys = notes[type]
    if (!keys) return
    const left = { ...keys }
    let dropped = false
    for (const k of present) {
      if (!(k in left)) continue
      delete left[k]
      dropped = true
    }
    if (!dropped) return
    notes[type] = left
    write(notes)
  } catch {
    // Kept: looked at again at the next scan.
  }
}

/** On leaving or entering a household: its notes were about the one before. */
export function forgetAllRemoved(): void {
  try {
    rmSync(notesPath(), { force: true })
  } catch {
    // An old note only matters for something told to the next household and lost since.
  }
}
