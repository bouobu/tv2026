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

type Notes = Record<string, string[]>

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
      if (Array.isArray(keys)) out[type] = keys.filter((k): k is string => typeof k === 'string')
    }
    return out
  } catch {
    return {}
  }
}

function write(notes: Notes): void {
  const path = notesPath()
  const beside = `${path}.tmp`
  writeFileSync(beside, JSON.stringify(notes), { encoding: 'utf-8', mode: 0o600 })
  renameSync(beside, path)
}

/** The person removed `key` (a provider identity, a setting name) here. */
export function noteRemoved(type: string, key: string): void {
  try {
    const notes = read()
    const keys = notes[type] ?? []
    if (keys.includes(key)) return
    notes[type] = [...keys, key]
    write(notes)
  } catch {
    // Not noted: the removal then stays on this PC until it can be (never the reverse).
  }
}

export function wasRemoved(type: string, key: string): boolean {
  return read()[type]?.includes(key) === true
}

/** It is here (again): an old note must not let a later disappearance pass for a removal. */
export function forgetRemoved(type: string, present: Iterable<string>): void {
  try {
    const notes = read()
    const keys = notes[type]
    if (!keys || keys.length === 0) return
    const here = new Set(present)
    const left = keys.filter((k) => !here.has(k))
    if (left.length === keys.length) return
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
