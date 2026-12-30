import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** L'app s'appelle « Zapp » partout où l'utilisateur la lit ; « TV2026 » reste un identifiant. */
const ROOT = join(__dirname, '../..')
const SOURCES = ['src', 'tizen-app/index.html', 'tizen-app/js', 'webos-app/js']

/** Les seules lignes qui gardent « TV2026 » : des valeurs, l'historique, et ce que Windows affiche. */
const KEPT: Record<string, string[]> = {
  'src/main/feedback/feedbackService.ts': ["'X-TV2026-Client': `tv2026/${ctx.appVersion}`"],
  'src/main/library/libraryProbe.ts': ["userAgent: 'TV2026',"],
  'src/renderer/src/features/settings/PhoneRemoteCard.tsx': [
    'TV2026) sur le <strong>réseau privé</strong>.'
  ],
  'src/shared/changelog.ts': ["'Première version de TV2026.',"]
}

function files(path: string): string[] {
  if (/\.\w+$/.test(path)) return /\.(tsx?|js|html)$/.test(path) ? [path] : []
  return readdirSync(join(ROOT, path)).flatMap((name) => files(`${path}/${name}`))
}

/** Le nom en toutes lettres, hors commentaires et hors identifiants (`TV2026Api`, `__TV2026_…`). */
function named(code: string): string[] {
  return code
    .replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line) && /\bTV2026\b/.test(line))
    .map((line) => line.trim())
}

describe('nom affiché', () => {
  it('ne montre plus « TV2026 » dans les textes du PC, du téléphone et de la TV', () => {
    const all = SOURCES.flatMap(files)
    expect(all.length).toBeGreaterThan(200)
    const found = Object.fromEntries(
      all
        .map((file) => [file, named(readFileSync(join(ROOT, file), 'utf8'))] as const)
        .filter(([, lines]) => lines.length > 0)
    )
    expect(found).toEqual(KEPT)
  })

  it('garde les identifiants dont dépendent les données et les mises à jour', () => {
    const builder = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8')
    expect(builder).toMatch(/^appId: io\.github\.charles331\.tv2026$/m)
    expect(builder).toMatch(/^productName: TV2026$/m)
    expect(builder).toMatch(/^ {2}shortcutName: Zapp$/m)
    expect(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).name).toBe('tv2026')
  })
})
