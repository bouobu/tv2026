/**
 * The versions last watched in SQLite, as the household sync reads and writes them
 * (migration 22). Needs the real database.
 */
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'tv2026-choicesrepo-'))
vi.mock('electron', () => ({ app: { getPath: () => dir } }))

const { initDatabase, closeDatabase, getDb } = await import('../../../src/main/store/db')
const choices = await import('../../../src/main/store/titleChoicesRepo')
const store = choices.householdTitleChoices

const ACC = 'a1b2c3d4e5f6a1b2c3d4e5f6'
const OTHER = 'ffffffffffffffffffffffff'
const NONE = { subtitle: null, audio: null, subtitleAt: 0, audioAt: 0 }
const at = (sourceId: string, itemId: number): unknown =>
  store.all().find((r) => r.sourceId === sourceId && r.itemId === itemId)

describe('the versions last watched, as the household sync sees them', () => {
  beforeAll(() => {
    initDatabase()
  })
  beforeEach(() => {
    getDb().exec('DELETE FROM title_choices')
    choices.onChoiceWritten(null)
    choices.onChoiceAccount(() => ACC)
  })
  afterAll(() => {
    choices.onChoiceAccount(null)
    closeDatabase()
    rmSync(dir, { recursive: true, force: true })
  })

  it('notes the account of a copy started here and tells it, whatever the listener does', () => {
    let told = 0
    choices.onChoiceWritten(() => {
      told++
      throw new Error('no')
    })
    choices.played('movie', 'default', 5, 1000)
    expect(told).toBe(1)
    expect(store.all()).toEqual([
      { kind: 'movie', sourceId: 'default', itemId: 5, identity: ACC, updatedAt: 1000, ...NONE }
    ])
    // An account that can't be read never gets in the way, and keeps what the row said.
    choices.onChoiceAccount(() => {
      throw new Error('the connections file cannot be read')
    })
    choices.played('movie', 'default', 5, 2000)
    expect(at('default', 5)).toMatchObject({ identity: ACC, updatedAt: 2000 })
    // What the sync writes is not told again.
    store.put({
      ...NONE,
      kind: 'movie',
      sourceId: 'default',
      itemId: 6,
      identity: ACC,
      updatedAt: 1
    })
    expect(told).toBe(2)
  })

  it('keeps the languages when the copy starts again, not those of another provider’s title', () => {
    const row = {
      kind: 'movie' as const,
      sourceId: 'default',
      itemId: 5,
      identity: ACC,
      subtitle: 'fr',
      audio: 'en',
      updatedAt: 10,
      subtitleAt: 11,
      audioAt: 12
    }
    store.put(row)
    choices.played('movie', 'default', 5, 1000)
    expect(at('default', 5)).toEqual({ ...row, updatedAt: 1000 })
    choices.onChoiceAccount(() => OTHER)
    choices.played('movie', 'default', 5, 2000)
    expect(at('default', 5)).toEqual({ ...row, ...NONE, identity: OTHER, updatedAt: 2000 })
  })

  it('merges a choice received with the one here, and replaces another provider’s', () => {
    const base = { kind: 'series' as const, sourceId: 'default', itemId: 5, identity: ACC }
    store.put({ ...base, subtitle: 'fr', audio: 'en', updatedAt: 10, subtitleAt: 30, audioAt: 5 })
    store.put({ ...base, subtitle: 'off', audio: 'it', updatedAt: 20, subtitleAt: 25, audioAt: 6 })
    expect(at('default', 5)).toEqual({
      ...base,
      subtitle: 'fr',
      audio: 'it',
      updatedAt: 20,
      subtitleAt: 30,
      audioAt: 6
    })
    store.put({ ...base, ...NONE, identity: OTHER, updatedAt: 1 })
    expect(at('default', 5)).toEqual({ ...base, ...NONE, identity: OTHER, updatedAt: 1 })
    store.remove('series', 'default', 5, ACC)
    expect(at('default', 5), 'not the one removed').toBeDefined()
    store.remove('movie', 'default', 5, OTHER)
    expect(at('default', 5), 'nor the film of that number').toBeDefined()
    store.remove('series', 'default', 5, OTHER)
    expect(store.all()).toEqual([])
    // A choice whose account was never noted goes too, or it would be sent back.
    choices.onChoiceAccount(null)
    choices.played('movie', 'default', 7, 100)
    store.remove('movie', 'default', 7, ACC)
    expect(store.all()).toEqual([])
  })

  it('moves a choice with its account, merged with the one there, never with another provider’s', () => {
    const film = { kind: 'movie' as const, ...NONE }
    store.put({ ...film, sourceId: 'old', itemId: 1, identity: ACC, updatedAt: 100 })
    store.put({ ...film, sourceId: 'old', itemId: 2, identity: ACC, updatedAt: 200 })
    store.put({ ...film, sourceId: 'old', itemId: 3, identity: ACC, updatedAt: 300 })
    store.put({
      ...film,
      sourceId: 'new',
      itemId: 2,
      identity: ACC,
      updatedAt: 150,
      audio: 'fr',
      audioAt: 5
    })
    store.put({ ...film, sourceId: 'new', itemId: 3, identity: OTHER, updatedAt: 50 })
    for (const id of [1, 2, 3, 99]) store.rehome('movie', 'old', id, 'new')
    expect(at('new', 1)).toMatchObject({ updatedAt: 100, identity: ACC })
    expect(at('new', 2)).toMatchObject({ updatedAt: 200, audio: 'fr' })
    expect(at('new', 3)).toMatchObject({ updatedAt: 50, identity: OTHER })
    expect(at('old', 1)).toBeUndefined()
    expect(at('old', 2)).toBeUndefined()
    expect(at('old', 3)).toMatchObject({ updatedAt: 300, identity: ACC })
  })

  it('notes the account of older choices at the start, and follows an account edited in place', () => {
    choices.onChoiceAccount(null)
    choices.played('movie', 'default', 1, 100)
    choices.played('movie', 'playlist', 2, 100)
    choices.onChoiceAccount(() => OTHER)
    choices.played('movie', 'default', 3, 100)
    expect(choices.noteMissingChoiceAccounts((id) => (id === 'default' ? ACC : null))).toBe(1)
    const noted = store.all().sort((a, b) => a.itemId - b.itemId)
    expect(noted.map((r) => [r.itemId, r.identity])).toEqual([
      [1, ACC],
      [2, null],
      [3, OTHER]
    ])
    const NEW = '0123456789abcdef01234567'
    choices.moveChoiceAccount('default', ACC, NEW)
    expect(at('default', 1)).toMatchObject({ identity: NEW })
    expect(at('default', 3)).toMatchObject({ identity: OTHER })
    store.keep('movie', 'playlist', 2, ACC)
    expect(at('playlist', 2)).toMatchObject({ identity: ACC })
  })

  it('opens a title on the copy the household watched last', () => {
    choices.played('movie', 'default', 10, 1000)
    store.put({
      ...NONE,
      kind: 'movie',
      sourceId: 'default',
      itemId: 11,
      identity: ACC,
      updatedAt: 5000
    })
    const copies = [10, 11].map((id) => ({ sourceId: 'default', id }))
    expect(choices.lastPlayedAmong('movie', copies)).toEqual({ sourceId: 'default', id: 11 })
  })
})
