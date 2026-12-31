import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DESKTOP_TRAY_ICON_PNG } from '../../src/main/remoteServer/iconPng'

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

const source = (file: string): string => readFileSync(join(ROOT, file), 'utf8')

function files(path: string): string[] {
  if (/\.\w+$/.test(path)) return /\.(tsx?|js|html)$/.test(path) ? [path] : []
  return readdirSync(join(ROOT, path)).flatMap((name) => files(`${path}/${name}`))
}

/**
 * Où commence et finit chaque commentaire. Un `/*` n'en ouvre un qu'en début de texte ou
 * après un blanc ou `{ ( , ; >` : celui de `video/*`, dans un texte, ne cache pas la suite.
 */
function comments(code: string): [start: number, end: number][] {
  const found: [number, number][] = []
  for (let at = 0; at < code.length; at++) {
    const close = code.startsWith('<!--', at)
      ? '-->'
      : code.startsWith('/*', at) && /^[\s{(,;>]?$/.test(code[at - 1] ?? '')
        ? '*/'
        : null
    const end = close ? code.indexOf(close, at + (close === '-->' ? 4 : 2)) : -1
    if (!close || end < 0) continue
    found.push([at, end + close.length])
    at = end + close.length - 1
  }
  return found
}

/** Les lignes où le nom est en toutes lettres, hors commentaires et identifiants (`TV2026Api`, `__TV2026_…`). */
function named(code: string): string[] {
  const skipped = comments(code)
  const lines = new Map<number, string>()
  for (const { index } of code.matchAll(/\bTV2026\b/g)) {
    if (skipped.some(([start, end]) => index >= start && index < end)) continue
    const start = code.lastIndexOf('\n', index) + 1
    const line = code.slice(start).split('\n', 1)[0].trim()
    if (!line.startsWith('//')) lines.set(start, line)
  }
  return [...lines.values()]
}

describe('nom affiché', () => {
  it('ne saute que les vrais commentaires', () => {
    expect(named('<!-- TV2026\nTV2026 --><p>Ouvre TV2026</p>')).toHaveLength(1)
    expect(named('/* TV2026 */ a\n// TV2026\n/** TV2026\n * TV2026 */')).toEqual([])
    expect(named("accept: '*/*'\nb('Ouvre TV2026') /* c */")).toHaveLength(1)
    expect(named("a('type=video/*')\nb('Ouvre TV2026') /* c */")).toHaveLength(1)
    expect(named('window.TV2026Api; __TV2026_X__')).toEqual([])
  })

  it('ne montre plus « TV2026 » dans les textes du PC, du téléphone et de la TV', () => {
    const all = SOURCES.flatMap(files)
    expect(all.length).toBeGreaterThan(200)
    const found = Object.fromEntries(
      all
        .map((file) => [file, named(source(file))] as const)
        .filter(([, lines]) => lines.length > 0)
    )
    expect(found).toEqual(KEPT)
  })

  it('garde les identifiants dont dépendent les données et les mises à jour', () => {
    const builder = source('electron-builder.yml')
    expect(builder).toMatch(/^appId: io\.github\.charles331\.tv2026$/m)
    expect(builder).toMatch(/^productName: TV2026$/m)
    expect(JSON.parse(source('package.json')).name).toBe('tv2026')
    expect(source('src/main/store/db.ts')).toContain("join(app.getPath('userData'), 'tv2026.db')")
    expect(source('src/main/index.ts')).toContain(
      "setAppUserModelId('io.github.charles331.tv2026')"
    )
    expect(source('tizen-app/config.xml')).toContain(
      '<tizen:application id="TV2026App0.TV2026" package="TV2026App0"'
    )
    expect(JSON.parse(source('webos-app/appinfo.json')).id).toBe('com.tv2026.app')
  })

  it('ne déplace pas le dossier des données, qu’Electron nomme d’après l’app', () => {
    // `productName` dans package.json, ou un de ces appels, ouvrirait une app vide.
    expect(JSON.parse(source('package.json'))).not.toHaveProperty('productName')
    const moving = /\.(setName|setPath)\(|\bapp\.name\s*=[^=]|--user-data-dir/
    expect(files('src/main').filter((file) => moving.test(source(file)))).toEqual([])
  })

  it('installe l’app sous le nom de Zapp', () => {
    const builder = source('electron-builder.yml')
    expect(builder).toMatch(/^ {2}shortcutName: Zapp$/m)
    expect(builder).toMatch(/^ {2}uninstallDisplayName: Zapp \$\{version\}$/m)
    expect(builder).toMatch(/^ {6}Name: Zapp$/m)
    expect(source('tizen-app/config.xml')).toContain('<name>Zapp</name>')
    expect(JSON.parse(source('webos-app/appinfo.json')).title).toBe('Zapp')
  })

  it('garde le logo de Zapp sur le PC', () => {
    // Empreintes de ce qu'écrit scripts/build-phone-icons.mjs, à changer avec le logo.
    const print = (data: Buffer): string =>
      createHash('sha256').update(data).digest('hex').slice(0, 16)
    expect(print(readFileSync(join(ROOT, 'build/icon.png')))).toBe('7954d8849e6025dd')
    expect(print(readFileSync(join(ROOT, 'build/icon.ico')))).toBe('9fa9cbaf0849a007')
    expect(print(DESKTOP_TRAY_ICON_PNG)).toBe('e1baf85560396729')
  })
})
