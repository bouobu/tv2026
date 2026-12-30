/**
 * La page « Zapp » du téléphone, construite par `npm run build:phone` dans
 * `out/phone` et lue une fois en mémoire : une requête ne touche jamais le disque.
 */
import { readdirSync, readFileSync } from 'fs'
import { extname, join } from 'path'

export interface PhoneBundle {
  indexHtml: Buffer
  assets: ReadonlyMap<string, { body: Buffer; type: string }>
}

export const PHONE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' http: https: data:",
  "media-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'"
].join('; ')

/** Ce que `/` répond (503) sans la page construite. Aucun style : la CSP n'en admet pas en ligne. */
export const MISSING_PHONE_PAGE = `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark light" />
    <title>Zapp</title>
  </head>
  <body>
    <h1>Zapp ne peut pas s’ouvrir</h1>
    <p>Il manque des fichiers à Zapp sur le PC. Ton téléphone reste appairé.</p>
    <p>Réinstalle Zapp sur le PC, puis relance-le.</p>
    <p>Depuis le code source : <code>npm run build:phone</code>, puis relance Zapp.</p>
    <p><a href="/">Réessayer</a></p>
  </body>
</html>
`

const ASSET_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
}

function readBundle(dir: string): PhoneBundle | null {
  try {
    const indexHtml = readFileSync(join(dir, 'index.html'))
    const assets = new Map<string, { body: Buffer; type: string }>()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const type = ASSET_TYPES[extname(entry.name)]
      if (entry.isFile() && type) {
        assets.set(entry.name, { body: readFileSync(join(dir, entry.name)), type })
      }
    }
    return { indexHtml, assets }
  } catch {
    return null
  }
}

/** Sans `dir` : à côté du processus principal construit, sinon depuis le dépôt. */
export function loadPhoneBundle(dir?: string): PhoneBundle | null {
  if (dir !== undefined) return readBundle(dir)
  return readBundle(join(__dirname, '../phone')) ?? readBundle(join(process.cwd(), 'out/phone'))
}
