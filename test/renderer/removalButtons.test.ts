/**
 * A provider removed on this PC is removed on every device of the household, with what was
 * watched on it. The ordinary button must only ask; the warning's own button does it.
 *
 * The two screens are not rendered by any test here, so this reads their source: which
 * button calls the removal as already confirmed. Crude, and it holds the one line that a
 * slip of a word would turn into "removed everywhere at the first click".
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const screen = (name: string): string =>
  readFileSync(join(__dirname, '../../src/renderer/src/features/settings', name), 'utf8')

/** The `onClick` of the button whose label is exactly `label`. */
function onClickOf(source: string, label: string): string {
  const at = source.search(new RegExp(`>\\s*${label}\\s*</Button>`))
  expect(at, `button « ${label} »`).toBeGreaterThan(-1)
  const opening = source.lastIndexOf('<Button', at)
  const onClick = /onClick=\{\(\) => ([^}]+)\}/.exec(source.slice(opening, at))
  expect(onClick, `onClick of « ${label} »`).not.toBeNull()
  return onClick![1]!.replace(/\s+/g, ' ').trim()
}

describe('removing a provider the household shares', () => {
  it('asks first on the account form: only the warning’s button clears as confirmed', () => {
    const source = screen('SettingsScreen.tsx')
    expect(onClickOf(source, 'Effacer')).toBe('void handleClearCreds(false)')
    expect(onClickOf(source, 'Effacer partout')).toBe('void handleClearCreds(true)')
    expect(source).toContain('mustConfirmRemoval(inHousehold, true, confirmed)')
  })

  it('asks first on the connections card: only the warning’s button deletes as confirmed', () => {
    const source = screen('MultiConnectionsCard.tsx')
    expect(onClickOf(source, 'Supprimer')).toBe('void handleDelete(c)')
    expect(onClickOf(source, 'Supprimer partout')).toBe('void handleDelete(c, true)')
    expect(source).toContain('profile: IptvConnectionProfile, confirmed = false')
    expect(source).toContain('mustConfirmRemoval(inHousehold, !!profile.baseUrl, confirmed)')
  })
})
