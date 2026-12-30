/* global Buffer, Image, URL, console, document, process */
/**
 * Regénère les icônes Zapp du téléphone et du PC à partir de `docs/brand/zapp-logo.svg` :
 *
 *   node scripts/build-phone-icons.mjs
 *
 * Écrit `src/main/remoteServer/iconPng.ts` (téléphone, et zone de notification du PC),
 * `build/icon.png` et `build/icon.ico` (app installée, raccourcis, installeur), et
 * reporte la nouvelle adresse versionnée dans `src/phone/index.html`. Utilise le navigateur de Playwright,
 * déjà là pour les essais : rien de plus à l'exécution de l'app.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const LOGO = join(ROOT, 'docs/brand/zapp-logo.svg')
const OUT = join(ROOT, 'src/main/remoteServer/iconPng.ts')
const PHONE_HTML = join(ROOT, 'src/phone/index.html')

// iOS et Android découpent eux-mêmes les coins : le fond va jusqu'aux bords.
const fullBleed = readFileSync(LOGO, 'utf8').replace(' rx="116"', '')
// Icône « maskable » : le dessin tient dans le disque de rayon 40 % qu'Android garde.
const maskable = fullBleed
  .replace(
    /(<rect [^>]*\/>)/,
    '$1<g transform="translate(256 256) scale(0.74) translate(-256 -256)">'
  )
  .replace('</svg>', '</g></svg>')

/** La version attendue par Playwright, sinon la dernière déjà en cache. */
function browserPath() {
  if (existsSync(chromium.executablePath())) return undefined
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), '.cache/ms-playwright')
  return (existsSync(cache) ? readdirSync(cache) : [])
    .filter((dir) => dir.startsWith('chromium_headless_shell-'))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
    .map((dir) => join(cache, dir, 'chrome-headless-shell-linux64/chrome-headless-shell'))
    .find(existsSync)
}

/** Un .ico de Windows : images 32 bits non compressées, que lisent aussi l'installeur et l'explorateur. */
function ico(images) {
  const entries = []
  const bodies = []
  let offset = 6 + 16 * images.length
  for (const { size, rgba } of images) {
    const header = Buffer.alloc(40)
    header.writeUInt32LE(40, 0)
    header.writeInt32LE(size, 4)
    header.writeInt32LE(size * 2, 8) // l'image, puis son masque
    header.writeUInt16LE(1, 12)
    header.writeUInt16LE(32, 14)
    const pixels = Buffer.alloc(size * size * 4)
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const from = (y * size + x) * 4
        const to = ((size - 1 - y) * size + x) * 4 // de bas en haut, en BVRA
        pixels[to] = rgba[from + 2]
        pixels[to + 1] = rgba[from + 1]
        pixels[to + 2] = rgba[from]
        pixels[to + 3] = rgba[from + 3]
      }
    }
    const mask = Buffer.alloc(Math.ceil(size / 32) * 4 * size)
    const body = Buffer.concat([header, pixels, mask])
    const entry = Buffer.alloc(16)
    entry[0] = entry[1] = size === 256 ? 0 : size
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(body.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += body.length
    entries.push(entry)
    bodies.push(body)
  }
  const head = Buffer.from([0, 0, 1, 0, images.length, 0])
  return Buffer.concat([head, ...entries, ...bodies])
}

const browser = await chromium.launch({ headless: true, executablePath: browserPath() })
async function render(svg, size) {
  const page = await browser.newPage({ viewport: { width: size, height: size } })
  const sized = svg.replace('width="512" height="512"', `width="${size}" height="${size}"`)
  await page.setContent(`<body style="margin:0">${sized}</body>`)
  // Sans `omitBackground`, Chromium écrit un PNG RVB : aucune transparence.
  const png = await page.screenshot()
  await page.close()
  return png
}
/** Le logo avec ses coins arrondis, transparents autour : en PNG et en points RVBA. */
async function renderDesktop(size) {
  const page = await browser.newPage()
  const drawn = await page.evaluate(
    async ([svg, px]) => {
      const image = new Image()
      image.src = `data:image/svg+xml,${encodeURIComponent(svg)}`
      await image.decode()
      const canvas = Object.assign(document.createElement('canvas'), { width: px, height: px })
      const ctx = canvas.getContext('2d')
      ctx.drawImage(image, 0, 0, px, px)
      return {
        png: canvas.toDataURL('image/png').split(',')[1],
        rgba: [...ctx.getImageData(0, 0, px, px).data]
      }
    },
    [
      readFileSync(LOGO, 'utf8').replace(
        'width="512" height="512"',
        `width="${size}" height="${size}"`
      ),
      size
    ]
  )
  await page.close()
  return { size, png: Buffer.from(drawn.png, 'base64'), rgba: drawn.rgba }
}
let touch, any, mask, tray, desktop
const windows = []
try {
  touch = await render(fullBleed, 180)
  any = await render(fullBleed, 512)
  mask = await render(maskable, 512)
  tray = (await renderDesktop(180)).png
  desktop = (await renderDesktop(512)).png
  for (const size of [16, 24, 32, 48, 64, 128, 256]) windows.push(await renderDesktop(size))
} finally {
  await browser.close()
}

const version = createHash('sha256')
  .update(touch)
  .update(any)
  .update(mask)
  .digest('hex')
  .slice(0, 8)
const png = (name, base64) => `export const ${name} = Buffer.from(\n  '${base64}',\n  'base64'\n)\n`
const url = (name, path) => `export const ${name} = '${path}?v=${version}'\n`

writeFileSync(
  OUT,
  `/**
 * Icônes PNG, écrites par \`scripts/build-phone-icons.mjs\`. Celles du téléphone sont opaques, à fond perdu.
 * Les adresses portent une version : un téléphone ne garde pas l'ancienne image en cache.
 */
${url('APPLE_TOUCH_ICON_URL', '/apple-touch-icon.png')}${url('PWA_ICON_512_URL', '/icon-512.png')}${url('PWA_ICON_MASKABLE_URL', '/icon-maskable-512.png')}
/** Zapp, écran d'accueil iOS (180 px). */
${png('APPLE_TOUCH_ICON_180_PNG', touch.toString('base64'))}
/** Zapp, manifeste (512 px). */
${png('PWA_ICON_512_PNG', any.toString('base64'))}
/** Zapp, manifeste Android « maskable » (512 px, dessin dans la zone sûre). */
${png('PWA_ICON_MASKABLE_512_PNG', mask.toString('base64'))}
/** Zapp, zone de notification du PC (180 px, coins transparents). */
${png('DESKTOP_TRAY_ICON_PNG', tray.toString('base64'))}`
)
writeFileSync(join(ROOT, 'build/icon.png'), desktop)
writeFileSync(join(ROOT, 'build/icon.ico'), ico(windows))
writeFileSync(
  PHONE_HTML,
  readFileSync(PHONE_HTML, 'utf8').replace(
    /href="\/apple-touch-icon\.png[^"]*"/,
    `href="/apple-touch-icon.png?v=${version}"`
  )
)
console.log(`Icônes écrites, version ${version}.`)
