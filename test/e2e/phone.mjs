/**
 * Essai de la page « Zapp » du téléphone dans un navigateur masqué, contre un PC
 * inventé (`phoneFixture.mjs`). `npm run test:phone` construit la page d'abord.
 *
 * Code de sortie 1 si un contrôle échoue. Captures dans `out/phone-shots/`.
 * `PHONE_CHROMIUM` : le navigateur à employer, sinon celui de Playwright.
 * `PHONE_ONLY` : ne lancer que les essais dont le nom contient ce texte.
 *
 * Ajouter un essai : `scenario('nom', { fixture, … }, async ({ page, … }) => { … })`.
 */
/* global process, console, setTimeout, URL, document, window, history, localStorage, getComputedStyle, innerHeight, PointerEvent, HTMLMediaElement, HTMLVideoElement, Event, Document, DOMException */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { build } from 'vite'
import { findHidden, findOverflow, findOverlaps, findSmallTargets } from './phoneChecks.mjs'
import { LONG_TITLE, REFUSALS, startPhoneFixture } from './phoneFixture.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const SHOTS = join(ROOT, 'out/phone-shots')
const GALLERY = join(ROOT, 'out/phone-gallery')

const SIZES = [
  { width: 320, height: 640 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 844, height: 390 }
]
const PHONE = SIZES[1]
const SECTIONS = ['Accueil', 'Films', 'Séries', 'Direct', 'Mes titres']

const failures = []
let current = ''
function check(label, ok, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures.push(`${current} : ${label}`)
}

// --- Contrôles de mise en page, à appeler sur chaque écran. ---
const nameOf = (page) => {
  const { width, height } = page.viewportSize()
  return `${width}×${height}`
}
const report = (label, problems) =>
  check(label, problems.length === 0, problems.slice(0, 5).join(' ; '))

async function expectNoOverflow(page) {
  report(`${nameOf(page)} : rien ne déborde`, await findOverflow(page))
}
async function expectNoOverlap(page) {
  report(`${nameOf(page)} : aucun texte n’en recouvre un autre`, await findOverlaps(page))
}
async function expectTouchTargets(page) {
  report(`${nameOf(page)} : boutons d’au moins 44 px`, await findSmallTargets(page))
}
/** En dessous de 16 px, iOS zoome sur la page quand on touche un champ. */
async function expectNoZoom(page) {
  const small = await page.evaluate(() =>
    [...document.querySelectorAll('select, textarea, input:not([type=range], [type=checkbox])')]
      .filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16)
      .map((el) => `${el.getAttribute('aria-label') ?? el.tagName} : ${getComputedStyle(el).fontSize}`)
  )
  report(`${nameOf(page)} : champs d’au moins 16 px`, small)
}
async function expectVisible(page, labels) {
  report(`${nameOf(page)} : ${labels.join(', ')} visibles`, await findHidden(page, labels))
}
/** Les contrôles valables partout, et une capture à regarder. */
async function expectSoundLayout(page, shot) {
  // Les animations d'ouverture et les images finies.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => {}))
    )
  )
  await page.evaluate(() => document.fonts.ready)
  await expectNoOverflow(page)
  await expectNoOverlap(page)
  await expectTouchTargets(page)
  await expectNoZoom(page)
  await capture(page, shot)
}
const capture = (page, shot) =>
  page.screenshot({ path: join(SHOTS, `${shot}-${nameOf(page)}.png`) })

// --- Essais. ---
const scenarios = []
/**
 * Un essai a son PC inventé, sa page ouverte et son contexte neuf.
 * - `fixture` : options de `startPhoneFixture`
 * - `size` : une de `SIZES` ; `path` : `/` ou une page de la galerie
 * - `clock` : l'heure du navigateur obéit à `page.clock`
 * - `video` : la page croit lire le HLS, voir `fakeVideo` ; `'blocked'` : pas sans geste ;
 *   `'none'` : elle ne le lit pas ; `'mac'` : avec volume, AirPlay et image dans l'image.
 *   Les autres sont comme un iPhone, où la page ne règle pas le volume
 * - `allowErrors` : les erreurs de console attendues, en expression régulière
 */
function scenario(name, options, run) {
  scenarios.push({ name, run, size: PHONE, path: '/', fixture: {}, ...options })
}

const button = (page, name) => page.getByRole('button', { name, exact: true })
const sheet = (page) => page.getByRole('dialog')
const phoneBack = (page) => page.evaluate(() => history.back())
/** Attend que `test` soit vrai ; rend `false` après 3 s au lieu de jeter. */
const until = (page, test, arg) =>
  page.waitForFunction(test, arg, { timeout: 3000 }).then(
    () => true,
    () => false
  )
const appears = (locator) =>
  locator.waitFor({ state: 'visible', timeout: 3000 }).then(
    () => true,
    () => false
  )
const vanishes = (locator) =>
  locator.waitFor({ state: 'detached', timeout: 3000 }).then(
    () => true,
    () => false
  )

// Un contrôle qui ne sait pas échouer ne prouve rien : on abîme la page exprès.
/** Ce que `find` trouve sur la page abîmée par `BROKEN[name]`, si elle était saine avant. */
async function findBroken(page, name, find) {
  const before = await find(page)
  const style = await page.addStyleTag({ url: `/broken/${name}.css` })
  const during = await find(page)
  await style.evaluate((el) => el.remove())
  return before.length === 0 ? during : []
}
async function expectCaught(page, label, name, find) {
  const found = await findBroken(page, name, find)
  check(`${label} : vu`, found.length > 0, found[0])
}
const findHiddenSections = (page) => findHidden(page, SECTIONS)

scenario('les contrôles savent échouer', {}, async ({ page, fixture }) => {
  await page.getByText('Pour toi').waitFor()
  await expectCaught(page, 'page trop large', 'overflow', findOverflow)
  await expectCaught(page, 'contenu trop large', 'wideContent', findOverflow)
  await expectCaught(page, 'en-tête trop large', 'wideHeader', findOverflow)
  await expectCaught(page, 'textes qui se recouvrent', 'overlap', findOverlaps)
  await expectCaught(page, 'bouton trop petit', 'targets', findSmallTargets)
  await expectCaught(page, 'bouton coupé', 'cutTargets', findSmallTargets)
  await expectCaught(page, 'rubrique hors de l’écran', 'hidden', findHiddenSections)
  await expectCaught(page, 'rubrique couverte', 'covered', findHiddenSections)

  await button(page, 'Écran de lecture : TV').click()
  await sheet(page).waitFor()
  await page.waitForTimeout(320)
  check('rubriques sous une feuille : vu', (await findHiddenSections(page)).length > 0)
  await expectCaught(page, 'feuille trop large', 'wideSheet', findOverflow)
  await expectCaught(page, 'textes d’une feuille qui se recouvrent', 'sheet', findOverlaps)
  await showToast(page, fixture)
  await expectCaught(page, 'message sur le texte d’une feuille', 'toast', findOverlaps)
})

/** Fait afficher un message par la page : la fin d'une mise à jour du catalogue. */
async function showToast(page, fixture) {
  const refresh = { target: 'all', step: null, error: null, finishedAt: null }
  fixture.sse('refresh', { ...refresh, running: true, summary: null })
  fixture.sse('refresh', { ...refresh, running: false, summary: 'Catalogue à jour.' })
  await page.getByText('Catalogue à jour.').waitFor()
}

for (const longTitles of [false, true]) {
  const kind = longTitles ? 'longs' : 'courts'
  for (const size of SIZES) {
    scenario(`cadre, titres ${kind}`, { size, fixture: { longTitles } }, async ({ page }) => {
      await page.getByText('En lecture sur la TV').waitFor()
      await page.getByRole('heading', { name: 'En direct' }).waitFor()
      await expectVisible(page, SECTIONS)
      await expectSoundLayout(page, `accueil-${kind}`)
      await button(page, 'Écran de lecture : TV').click()
      await sheet(page).waitFor()
      await expectSoundLayout(page, `ecrans-${kind}`)
    })

    scenario(
      `composants, titres ${kind}`,
      { size, path: longTitles ? '/gallery-long' : '/gallery' },
      async ({ page }) => {
        await page.getByText('En lecture sur la TV').waitFor()
        await expectSoundLayout(page, `composants-${kind}`)
        const steps = await page.evaluate(() => {
          const main = document.querySelector('main')
          return Math.ceil((main.scrollHeight - main.clientHeight) / main.clientHeight)
        })
        for (let step = 1; step <= steps; step++) {
          await page.evaluate((n) => {
            const main = document.querySelector('main')
            main.scrollTop = n * main.clientHeight
          }, step)
          report(
            `${nameOf(page)} : bas de page ${step}, aucun recouvrement`,
            await findOverlaps(page)
          )
          await capture(page, `composants-${kind}-${step}`)
        }
      }
    )
  }
}

scenario('navigation', {}, async ({ page, fixture }) => {
  const address = `${fixture.url}/`
  const length = await page.evaluate(() => history.length)
  for (const name of ['Films', 'Séries', 'Direct']) await button(page, name).click()
  check(
    'les rubriques ne remplissent pas l’historique',
    (await page.evaluate(() => history.length)) === length
  )
  const marked = () => page.locator('[aria-current="page"]').textContent()
  check('la rubrique ouverte est marquée', (await marked()) === 'Direct')
  check(
    'la recherche annonce sa portée',
    await appears(button(page, 'Rechercher : Chaîne ou programme…'))
  )
  await capture(page, 'direct')

  await button(page, 'Télécommande').click()
  check('la télécommande est une page', await appears(button(page, 'Fermer')))
  await button(page, 'Pilotage : TV. Choisir l’écran').click()
  await sheet(page).waitFor()
  check('l’adresse ne change pas', page.url() === address, page.url())

  await page.reload()
  check('rechargée, la feuille est encore ouverte', await appears(sheet(page)))
  await phoneBack(page)
  check('Retour ferme la feuille', await vanishes(sheet(page)))
  check('… et garde la page', await button(page, 'Fermer').isVisible())
  await phoneBack(page)
  check('Retour revient à la rubrique', await appears(button(page, 'Direct')))
  check('… la même qu’avant', (await marked()) === 'Direct')

  await page.goForward()
  check('Suivant rouvre la page', await appears(button(page, 'Fermer')))
  await button(page, 'Fermer').click()
  check('la croix de la page aussi', await appears(button(page, 'Direct')))
  check('l’adresse n’a toujours pas changé', page.url() === address, page.url())
})

scenario(
  'jeton d’appairage dans l’adresse',
  { path: '/?pair=invente' },
  async ({ page, fixture }) => {
    await button(page, 'Accueil').waitFor()
    check('il en est retiré', page.url() === `${fixture.url}/`, page.url())
  }
)

scenario('hauteur de défilement', { path: '/gallery-late' }, async ({ page }) => {
  const open = button(page, 'Souvenirs de juillet Enregistrement, 700 Mo')
  const top = () => page.evaluate(() => document.querySelector('main').scrollTop)
  await open.waitFor()
  await open.scrollIntoViewIfNeeded()
  const before = await top()
  await open.click()
  await page.getByText('Une fiche').waitFor()
  check('la fiche s’ouvre en haut', before > 200 && (await top()) === 0, `${before} px avant`)
  await phoneBack(page)
  await until(page, (y) => Math.abs(document.querySelector('main').scrollTop - y) < 2, before)
  check(
    'la page revient à la même hauteur, contenu en retard',
    Math.abs((await top()) - before) < 2,
    `${await top()} px`
  )
  await page.reload()
  await until(page, (y) => Math.abs(document.querySelector('main').scrollTop - y) < 2, before)
  check('… et après un rechargement', Math.abs((await top()) - before) < 2, `${await top()} px`)
})

scenario('feuille', {}, async ({ page }) => {
  const opener = button(page, 'Écran de lecture : TV')
  await opener.waitFor()
  const reopen = async () => {
    await opener.focus()
    await page.keyboard.press('Enter')
    await sheet(page).waitFor()
    await page.waitForTimeout(320)
  }
  const drag = async (distance) => {
    const box = await sheet(page).boundingBox()
    await page.mouse.move(box.x + 60, box.y + 30)
    await page.mouse.down()
    await page.mouse.move(box.x + 60, box.y + 30 + distance, { steps: 5 })
    await page.mouse.up()
  }

  await reopen()
  check('elle prend le focus', await sheet(page).evaluate((el) => el === document.activeElement))
  check(
    'la page derrière est inerte',
    await until(page, () => document.querySelector('main').closest('[inert]') !== null)
  )
  await page.keyboard.press('Escape')
  check('Échap la ferme', await vanishes(sheet(page)))
  check(
    'le focus revient au bouton',
    await until(
      page,
      () => document.activeElement?.getAttribute('aria-label') === 'Écran de lecture : TV'
    )
  )

  await reopen()
  await page.mouse.click(190, 60)
  check('un appui à côté la ferme', await vanishes(sheet(page)))
  await reopen()
  await drag(40)
  await page.waitForTimeout(100)
  const { y, height } = await sheet(page).boundingBox()
  const screen = await page.evaluate(() => innerHeight)
  check('un petit glissement ne la ferme pas', Math.abs(y + height - screen) < 1)
  await drag(160)
  check('un grand glissement la ferme', await vanishes(sheet(page)))
  await reopen()
  await sheet(page).getByRole('button', { name: 'Fermer' }).dblclick()
  check(
    'un double appui ne ferme que la feuille',
    (await vanishes(sheet(page))) && (await opener.isVisible())
  )

  await button(page, 'Menu').click()
  check('le menu s’ouvre', await appears(sheet(page).getByRole('heading', { name: 'Menu' })))
})

scenario('focus autour des feuilles', { path: '/gallery' }, async ({ page }) => {
  const focused = () =>
    page.evaluate(() => {
      const el = document.activeElement
      return el.getAttribute('aria-label') ?? el.tagName
    })
  const closed = async () => {
    await page.keyboard.press('Escape')
    await vanishes(sheet(page))
    await page.waitForTimeout(50)
  }
  const opener = button(page, 'Écran de lecture : TV')
  await opener.focus()
  await page.keyboard.press('Enter')
  await sheet(page).getByRole('button', { name: 'Remplacer' }).click()
  await sheet(page).getByRole('heading', { name: 'Seconde feuille' }).waitFor()
  check(
    'la feuille qui en remplace une prend le focus',
    await sheet(page).evaluate((el) => el === document.activeElement)
  )
  await closed()
  check(
    'fermée, elle le rend au premier bouton',
    (await focused()) === 'Écran de lecture : TV',
    await focused()
  )

  await opener.click()
  await sheet(page).waitFor()
  await page.reload()
  await sheet(page).waitFor()
  await closed()
  check('après un rechargement, il va au contenu', (await focused()) === 'MAIN', await focused())
})

scenario('deux doigts sur une feuille', {}, async ({ page }) => {
  await button(page, 'Menu').click()
  await sheet(page).waitFor()
  await page.waitForTimeout(320)
  const moved = await sheet(page).evaluate((panel) => {
    const handle = panel.firstElementChild
    handle.setPointerCapture = () => {}
    const fire = (type, pointerId, clientY) =>
      handle.dispatchEvent(new PointerEvent(type, { pointerId, clientY, bubbles: true }))
    fire('pointerdown', 1, 100)
    fire('pointermove', 1, 130)
    fire('pointerdown', 2, 400)
    fire('pointermove', 2, 600)
    fire('pointerup', 2, 600)
    const { transform } = panel.style
    fire('pointerup', 1, 130)
    return transform
  })
  check('seul le premier la déplace', moved === 'translateY(30px)', moved)
  await page.waitForTimeout(100)
  check('le second ne la ferme pas', await sheet(page).isVisible())
})

scenario('message pendant une feuille', {}, async ({ page, fixture }) => {
  await button(page, 'Écran de lecture : TV').click()
  await sheet(page).waitFor()
  const row = sheet(page).getByRole('button', { name: /^PC/ })
  await page.waitForTimeout(320)
  const before = (await row.boundingBox()).y
  await showToast(page, fixture)
  await expectSoundLayout(page, 'message-feuille')
  check('les lignes ne bougent pas', Math.abs((await row.boundingBox()).y - before) < 1)
})

scenario('message sur une longue feuille', { path: '/gallery' }, async ({ page }) => {
  await button(page, 'Écran de lecture : TV').click()
  await sheet(page).getByRole('button', { name: 'Longue liste' }).click()
  await sheet(page).getByRole('heading', { name: 'Longue liste' }).waitFor()
  await page.waitForTimeout(320)
  const row = sheet(page).getByRole('button', { name: 'Ligne 9' })
  await row.scrollIntoViewIfNeeded()
  const before = await row.boundingBox()
  const body = () => page.locator('[data-sheet-body]').evaluate((el) => el.clientHeight)
  const height = await body()
  await row.click()
  await page.locator('[data-toast]').waitFor()
  const after = await row.boundingBox()
  check('la ligne sous le doigt ne bouge pas', after.y === before.y, `${before.y} → ${after.y}`)
  check('aucune ligne n’est cachée', (await body()) === height, `${height} → ${await body()} px`)
  const toast = await page.locator('[data-toast]').boundingBox()
  const panel = await sheet(page).boundingBox()
  check(
    'le message tient au-dessus de la feuille',
    toast.y >= 0 && toast.y + toast.height <= panel.y,
    `${toast.y} à ${toast.y + toast.height}, feuille à ${panel.y}`
  )
  await expectSoundLayout(page, 'message-longue-feuille')
})
for (const size of [SIZES[0], SIZES[3]]) {
  scenario('long message, petit écran', { path: '/gallery', size }, async ({ page }) => {
    await button(page, 'Écran de lecture : TV').click()
    await sheet(page).getByRole('button', { name: 'Longue liste' }).click()
    await sheet(page).getByRole('button', { name: 'Ligne 2', exact: true }).click()
    await page.waitForTimeout(320)
    const toast = await page.locator('[data-toast]').boundingBox()
    check('le message tient dans l’écran', toast.y >= 0, `${toast.y} px`)
    await expectSoundLayout(page, 'message-longue-feuille')
  })
}

scenario('zone des messages', {}, async ({ page, fixture }) => {
  await button(page, 'Menu').waitFor()
  // La zone de la page : hors du cadre et de la feuille.
  const region = await page.evaluateHandle(() => document.querySelector('#root > [role="status"]'))
  await button(page, 'Menu').click()
  await sheet(page).waitFor()
  await showToast(page, fixture)
  check(
    'pendant une feuille, elle reste en place et vide',
    await region.evaluate((el) => el?.isConnected === true && el.textContent === '')
  )
  await page.keyboard.press('Escape')
  await vanishes(sheet(page))
  check(
    '… et annonce ce qui reste à dire quand la feuille se ferme',
    await region.evaluate((el) => el?.isConnected === true && el.textContent !== '')
  )
})

// --- Le lecteur. Le PC inventé n'a pas de vidéo : l'élément <video> est inventé aussi. ---
/**
 * Remplace la lecture dans la page : aucune image, mais les mêmes propriétés et
 * événements. `window.fakeVideo` fait avancer, finir ou échouer la vidéo.
 */
function fakeVideo({ blocked, hls, mac }) {
  const proto = HTMLMediaElement.prototype
  const control = { blocked, src: '', time: 0, paused: true, fullscreen: 0, element: null }
  const fire = (type) => control.element.dispatchEvent(new Event(type))
  const define = (name, descriptor) =>
    Object.defineProperty(proto, name, { configurable: true, ...descriptor })
  define('src', {
    get: () => control.src,
    set(value) {
      control.element = this
      control.src = value
    }
  })
  define('currentTime', { get: () => control.time })
  define('paused', { get: () => control.paused })
  proto.canPlayType = (type) => (hls && /mpegurl/i.test(type) ? 'maybe' : '')
  proto.load = () => Object.assign(control, { time: 0, paused: true })
  proto.play = async () => {
    if (control.blocked) throw new DOMException('geste', 'NotAllowedError')
    control.paused = false
    fire('playing')
  }
  proto.pause = () => {
    if (control.paused) return
    control.paused = true
    fire('pause')
  }
  delete HTMLVideoElement.prototype.requestPictureInPicture
  if (mac) {
    Object.assign(control, { volume: 1, muted: false, picker: 0, mode: 'inline', wireless: false })
    for (const name of ['volume', 'muted']) {
      define(name, {
        get: () => control[name],
        set(value) {
          control[name] = value
          this.dispatchEvent(new Event('volumechange'))
        }
      })
    }
    define('webkitPresentationMode', { get: () => control.mode })
    define('webkitCurrentPlaybackTargetIsWireless', { get: () => control.wireless })
    proto.webkitSupportsPresentationMode = () => true
    proto.webkitSetPresentationMode = function (mode) {
      control.mode = mode
      this.dispatchEvent(new Event('webkitpresentationmodechanged'))
    }
    proto.webkitShowPlaybackTargetPicker = () => void control.picker++
  } else {
    define('volume', { get: () => 1, set: () => {} })
  }
  HTMLVideoElement.prototype.requestFullscreen = async () => void control.fullscreen++
  window.fakeVideo = Object.assign(control, {
    fire,
    /** Un appareil AirPlay arrive à portée, ou s'en va. */
    airplay(availability) {
      const event = new Event('webkitplaybacktargetavailabilitychanged')
      control.element.dispatchEvent(Object.assign(event, { availability }))
    },
    wirelessly(on) {
      control.wireless = on
      fire('webkitcurrentplaybacktargetiswirelesschanged')
    },
    at(secs) {
      control.time = secs
      fire('timeupdate')
    }
  })
}

const EPISODE = {
  payload: { type: 'episode', id: 101, seriesId: 3, sourceId: 'a' },
  title: 'Les Hauts Plateaux S01E01',
  startSecs: 2280,
  next: {
    payload: { type: 'episode', id: 102, seriesId: 3, sourceId: 'a' },
    title: 'Les Hauts Plateaux S01E02'
  }
}
const FILM = { payload: { type: 'movie', id: 7, sourceId: 'a' }, title: 'La Marée haute' }
const LIVE = { payload: { type: 'live', id: 201, sourceId: 'a' }, title: 'Chaîne Une' }

/** Appelle un lancement de `src/phone/lib/launch.ts`, comme le fera un écran. */
async function zapp(page, name, ...args) {
  await page.waitForFunction(() => window.zapp && document.querySelector('header'))
  await page.evaluate(([fn, rest]) => void window.zapp[fn](...rest), [name, args])
}
/** Prête, et pas seulement en préparation. */
const playing = (page) =>
  page.getByRole('button', { name: 'Pause', exact: true, disabled: false }).waitFor()
const videoDoes = (page, name, arg) =>
  page.evaluate(([fn, value]) => window.fakeVideo[fn](value), [name, arg])
const sentTo = (fixture, path) => fixture.calls.filter((c) => c.path === path).map((c) => c.body)
/** Le PC a tout reçu : la page affiche souvent le résultat avant que la demande n'arrive. */
async function received(test) {
  for (let tries = 0; tries < 60 && !test(); tries++) {
    await new Promise((done) => setTimeout(done, 50))
  }
  return Boolean(test())
}
const posts = (fixture) => fixture.calls.filter((c) => c.method === 'POST').map((c) => c.path)
const noToast = (page) => vanishes(page.locator('[data-toast]'))
const PLAYER = { path: '/gallery-app', video: 'ok', fixture: { tvPlaying: false } }
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const slider = (page, name) => page.getByRole('slider', { name })
/** Tient le curseur à la part `at` de sa largeur. */
async function grab(page, name, at) {
  const box = await slider(page, name).boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * at, box.y + box.height / 2, { steps: 4 })
}
const valueOf = (page, name) => slider(page, name).evaluate((el) => Number(el.value))

for (const longTitles of [false, true]) {
  const kind = longTitles ? 'longs' : 'courts'
  for (const size of SIZES) {
    const options = { ...PLAYER, size, fixture: { ...PLAYER.fixture, longTitles } }
    scenario(`lecteur, titres ${kind}`, options, async ({ page }) => {
      const film = { ...FILM, startSecs: 2280 }
      if (!longTitles) {
        // La maquette : un film, une seule piste.
        await zapp(page, 'launch', film, 'phone')
        await playing(page)
        await videoDoes(page, 'at', 5)
        await page.getByText('38:05').waitFor()
        await expectSoundLayout(page, 'lecteur-film')
        await button(page, 'Fermer').click()
        await vanishes(button(page, 'Continuer sur la TV'))
      }
      const title = longTitles ? `${LONG_TITLE} S01E02` : EPISODE.next.title
      const next = { ...EPISODE.next, title }
      await zapp(page, 'launch', { ...EPISODE, next }, 'phone')
      await playing(page)
      await expectSoundLayout(page, `lecteur-serie-${kind}`)
      await page.evaluate(() => {
        const main = document.querySelector('main')
        main.scrollTop = main.scrollHeight
      })
      report(`${nameOf(page)} : bas de page, aucun recouvrement`, await findOverlaps(page))
      await capture(page, `lecteur-serie-${kind}-bas`)
    })

    scenario(`feuille VLC, titres ${kind}`, { ...options, video: 'none' }, async ({ page }) => {
      const next = {
        ...EPISODE.next,
        title: longTitles ? `${LONG_TITLE} S01E02` : EPISODE.next.title
      }
      await zapp(page, 'launch', { ...EPISODE, next }, 'phone')
      check(
        'sans HLS, VLC est proposé',
        await appears(sheet(page).getByRole('link', { name: 'Ouvrir dans VLC' }))
      )
      await expectSoundLayout(page, `vlc-${kind}`)
    })
  }
}

scenario('lecture sur le téléphone', PLAYER, async ({ page, fixture }) => {
  await zapp(page, 'launch', EPISODE, 'phone')
  await playing(page)
  check(
    'le PC prépare le bon épisode, au bon endroit',
    JSON.stringify(sentTo(fixture, '/api/hls/start')) ===
      JSON.stringify([{ ...EPISODE.payload, startSecs: 2280 }])
  )
  check(
    'la vidéo vient du même serveur, et se lit dans la page',
    await page.evaluate(
      () =>
        /^\/hls\/[\w-]+\/index\.m3u8$/.test(window.fakeVideo.src) &&
        document.querySelector('video').hasAttribute('playsinline')
    )
  )
  await videoDoes(page, 'at', 5)
  check('le temps écoulé et le temps restant', await appears(page.getByText('38:05')))
  check('… avec un signe moins', await appears(page.getByText('−01:13:55')))
  await button(page, 'Pause').click()
  check('la pause se voit', await appears(button(page, 'Lecture')))
  check(
    '… et enregistre la position',
    await received(() =>
      sentTo(fixture, '/api/progress').some((b) => b.positionSecs === 2285 && b.sourceId === 'a')
    )
  )
  await button(page, 'Lecture').click()
  await playing(page)

  const starts = () => sentTo(fixture, '/api/hls/start')
  await button(page, '+30 s').click()
  check('+30 s', await appears(page.getByText('38:35')))
  await button(page, '−15 s').click()
  check('−15 s', await appears(page.getByText('38:20')))
  check(
    'chacun demande une session',
    await received(
      () =>
        starts()
          .map((b) => b.startSecs)
          .join() === '2280,2315,2300'
    )
  )
  const bar = page.getByRole('slider')
  const box = await bar.boundingBox()
  await page.mouse.move(box.x + 100, box.y + 22)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + 22, { steps: 6 })
  const held = starts().length
  check('le curseur tenu montre le temps, sans rien lancer', held === 3)
  await page.mouse.up()
  await received(() => starts().length > held)
  await playing(page)
  const middle = starts().at(-1).startSecs
  check(
    'lâché, il lance une fois',
    starts().length === 4 && Math.abs(middle - 3360) < 120,
    `${middle} s`
  )
  await page.getByLabel('Piste audio').selectOption({ label: 'Anglais (ENG)' })
  check(
    'la piste change, au même endroit',
    await received(() => starts().at(-1).audioOrder === 1 && starts().at(-1).startSecs === middle)
  )
  await playing(page)
  await button(page, 'Plein écran').click()
  check('plein écran', (await page.evaluate(() => window.fakeVideo.fullscreen)) === 1)

  await videoDoes(page, 'fire', 'ended')
  check('la fin le dit', await appears(page.getByText('C’est la fin.')))
  await capture(page, 'lecteur-fin')
  await button(page, 'Suivant : S01E02 · Les Hauts Plateaux').click()
  await playing(page)
  check('l’épisode suivant part', starts().at(-1).id === 102)
  check(
    '… et n’a pas de suite',
    await vanishes(button(page, 'Suivant : S01E02 · Les Hauts Plateaux'))
  )
  await phoneBack(page)
  check('Retour quitte le lecteur', await appears(button(page, 'Menu')))
  check('… et arrête la lecture', await received(() => posts(fixture).at(-1) === '/api/hls/stop'))
})

scenario('lecteur, curseur tenu quand le titre change', PLAYER, async ({ page, fixture }) => {
  await zapp(page, 'launch', EPISODE, 'phone')
  await playing(page)
  const starts = () => sentTo(fixture, '/api/hls/start')
  await grab(page, 'Position dans la vidéo', 0.9)
  await button(page, 'Suivant : S01E02 · Les Hauts Plateaux').evaluate((el) => el.click())
  await received(() => starts().at(-1).id === 102)
  await playing(page)
  await page.mouse.up()
  await sleep(500)
  check(
    'rien ne part pour le nouveau titre',
    starts().length === 2 && !starts()[1].startSecs,
    JSON.stringify(starts().slice(1))
  )
})

for (const size of SIZES) {
  scenario(
    'lecteur, AirPlay, image dans l’image et volume',
    { ...PLAYER, video: 'mac', size },
    async ({ page }) => {
      await zapp(page, 'launch', EPISODE, 'phone')
      await playing(page)
      const video = (key) => page.evaluate((name) => window.fakeVideo[name], key)
      const airplay = button(page, 'AirPlay')
      const pip = button(page, 'Image dans l’image')
      check('sans appareil à portée, pas d’AirPlay', (await airplay.count()) === 0)
      await videoDoes(page, 'airplay', 'available')
      check('un appareil arrive : AirPlay', await appears(airplay))
      await expectSoundLayout(page, 'lecteur-modes')
      await airplay.click()
      check('il ouvre le choix du téléphone', (await video('picker')) === 1)
      await videoDoes(page, 'wirelessly', true)
      check(
        'en AirPlay, le bouton le dit',
        await until(page, () =>
          [...document.querySelectorAll('[aria-pressed="true"]')].some(
            (b) => b.textContent === 'AirPlay'
          )
        )
      )
      await videoDoes(page, 'wirelessly', false)

      await pip.click()
      check('l’image dans l’image s’ouvre', (await video('mode')) === 'picture-in-picture')
      check('… et le bouton le dit', (await pip.getAttribute('aria-pressed')) === 'true')
      await page.evaluate(() => document.querySelector('video').webkitSetPresentationMode('inline'))
      check(
        'fermée depuis sa fenêtre, il suit',
        await until(
          page,
          () =>
            ![...document.querySelectorAll('[aria-pressed="true"]')].some(
              (b) => b.textContent === 'Image dans l’image'
            )
        )
      )

      await button(page, 'Couper le son').click()
      check(
        'son nom suffit à dire son état',
        (await button(page, 'Remettre le son').getAttribute('aria-pressed')) === null
      )
      check('le son se coupe', (await video('muted')) === true)
      check('… et se rend', await appears(button(page, 'Remettre le son')))
      await slider(page, 'Volume').fill('40')
      check(
        'le volume se règle, et rend le son',
        (await video('volume')) === 0.4 && (await video('muted')) === false
      )

      await pip.click()
      await videoDoes(page, 'fire', 'error')
      await page.getByText(/^La lecture a été interrompue/).waitFor()
      check('une lecture arrêtée quitte l’image dans l’image', (await video('mode')) === 'inline')
      await button(page, 'Réessayer').click()
      await playing(page)
      await pip.click()
      await button(page, 'Fermer').click()
      check('quitter le lecteur aussi', await until(page, () => window.fakeVideo.mode === 'inline'))
    }
  )
}

scenario('lecteur d’un iPhone', PLAYER, async ({ page }) => {
  await zapp(page, 'launch', EPISODE, 'phone')
  await playing(page)
  await page.waitForTimeout(100)
  check(
    'pas de volume : la page ne peut pas le régler',
    (await slider(page, 'Volume').count()) === 0 &&
      (await button(page, 'Couper le son').count()) === 0
  )
  check(
    'ni AirPlay ni image dans l’image sans le navigateur',
    (await button(page, 'AirPlay').count()) === 0 &&
      (await button(page, 'Image dans l’image').count()) === 0
  )
})

scenario('départ bloqué', { ...PLAYER, video: 'blocked' }, async ({ page }) => {
  await zapp(page, 'launch', FILM, 'phone')
  const start = button(page, 'Lancer la lecture')
  check('le navigateur refuse : un bouton le demande', await appears(start))
  await expectSoundLayout(page, 'lecteur-bloque')
  await page.evaluate(() => void (window.fakeVideo.blocked = false))
  await start.click()
  check('il lance la lecture', await appears(button(page, 'Pause')))
  check('… et s’en va', await vanishes(start))
})

scenario('direct sur le téléphone', PLAYER, async ({ page }) => {
  await zapp(page, 'launch', LIVE, 'phone')
  await playing(page)
  check('ni curseur ni sauts', (await page.getByRole('slider').count()) === 0)
  await expectSoundLayout(page, 'lecteur-direct')
})

scenario('lecture en échec', PLAYER, async ({ page, fixture }) => {
  await zapp(page, 'launch', FILM, 'phone')
  await playing(page)
  await videoDoes(page, 'at', 90)
  await videoDoes(page, 'fire', 'error')
  check('l’échec se dit', await appears(page.getByText(/^La lecture a été interrompue/)))
  await expectSoundLayout(page, 'lecteur-echec')
  await button(page, 'Réessayer').click()
  await playing(page)
  check(
    '« Réessayer » garde la position',
    sentTo(fixture, '/api/hls/start').at(-1).startSecs === 90
  )

  fixture.sse('player', { state: 'loading', source: 'stream', title: 'X', positionSecs: 0 })
  check(
    'un autre écran prend la connexion : la page le dit',
    await appears(page.getByText('Lecture arrêtée : un autre écran utilise la connexion IPTV.'))
  )
  await expectSoundLayout(page, 'lecteur-interrompu')
})

scenario('du téléphone à la TV', PLAYER, async ({ page, fixture }) => {
  await zapp(page, 'launch', EPISODE, 'phone')
  await playing(page)
  await videoDoes(page, 'at', 5)
  await videoDoes(page, 'at', 25)
  await received(() => posts(fixture).includes('/api/progress'))
  const from = posts(fixture).length
  await button(page, 'Continuer sur la TV').click()
  check('la page revient', await appears(button(page, 'Menu')))
  check('… et montre la TV', await appears(page.getByText('En lecture sur la TV')))
  check(
    'enregistrer, arrêter, puis lancer',
    posts(fixture).slice(from).join() === '/api/progress,/api/hls/stop,/api/play',
    posts(fixture).slice(from).join()
  )
  check('la position enregistrée', sentTo(fixture, '/api/progress').at(-1).positionSecs === 2305)
  check('… et demandée à la TV', sentTo(fixture, '/api/play').at(-1).startSecs === 2305)
  await capture(page, 'telephone-vers-tv')
})

scenario('TV éteinte', { ...PLAYER, fixture: { tvOnline: false } }, async ({ page, fixture }) => {
  await zapp(page, 'launch', FILM, 'phone')
  await playing(page)
  await button(page, 'Continuer sur la TV').click()
  check('la page dit pourquoi', await appears(page.getByText(/^La TV est hors ligne/)))
  check('… et continue de lire', await button(page, 'Pause').isVisible())
  check('… sans rien arrêter', !posts(fixture).includes('/api/hls/stop'))
  await noToast(page)
})

scenario(
  'lancer sur une TV éteinte',
  { ...PLAYER, fixture: { tvOnline: false }, allowErrors: /409/ },
  async ({ page }) => {
    await zapp(page, 'launch', FILM, 'samsung')
    check('le choix de l’écran s’ouvre', await appears(sheet(page).getByText('Regarder sur')))
    check('… avec la raison', await appears(sheet(page).getByText(/^La TV est hors ligne/)))
    await expectSoundLayout(page, 'lancement-tv-eteinte')
  }
)

scenario('de la TV au téléphone', { ...PLAYER, fixture: {} }, async ({ page, fixture }) => {
  await page.getByText('En lecture sur la TV').waitFor()
  await zapp(page, 'continueOnPhone')
  await playing(page)
  check(
    'la TV s’arrête, puis le téléphone reprend',
    posts(fixture).join() === '/api/player,/api/hls/start',
    posts(fixture).join()
  )
  check('… au même endroit', sentTo(fixture, '/api/hls/start')[0].startSecs === 1752)
})

const refused = ['/api/hls/start', '/api/play']
scenario(
  'de la TV au téléphone, en échec',
  { ...PLAYER, fixture: { failing: refused }, allowErrors: /500/ },
  async ({ page, fixture }) => {
    await page.getByText('En lecture sur la TV').waitFor()
    await zapp(page, 'continueOnPhone')
    const back = button(page, 'Reprendre sur la TV')
    check('la page propose de rendre la lecture à la TV', await appears(back))
    await expectSoundLayout(page, 'lecteur-rendre-tv')
    await back.click()
    check('la TV refuse aussi : la page le dit', await appears(page.locator('[data-toast]')))
    check('… et le propose encore', await appears(back))
    await noToast(page)
    await expectSoundLayout(page, 'lecteur-rendre-tv-encore')
    refused.pop()
    await back.click()
    check('la TV reprend', await appears(page.getByText('En lecture sur la TV')))
    check('… à la position qu’elle avait', sentTo(fixture, '/api/play').at(-1).startSecs === 1752)
  }
)

scenario('VLC depuis le lecteur', PLAYER, async ({ page, fixture }) => {
  await zapp(page, 'launch', EPISODE, 'phone')
  await playing(page)
  await button(page, 'Ouvrir dans VLC').click()
  const link = sheet(page).getByRole('link', { name: 'Ouvrir dans VLC' })
  await link.waitFor()
  check(
    'la connexion est rendue avant',
    posts(fixture).slice(-2).join() === '/api/hls/stop,/api/media-link',
    posts(fixture).join()
  )
  check(
    'le lien est celui du PC',
    (await link.getAttribute('href')) === `${fixture.url}/media/essai`
  )
  await button(page, 'Copier l’adresse de la vidéo').click()
  check('copier répond', await appears(page.locator('[data-toast]')))
  await capture(page, 'vlc-copie')
  await button(sheet(page), 'Suivant : S01E02 · Les Hauts Plateaux').click()
  await until(
    page,
    () => !document.querySelector('[role="dialog"]').textContent.includes('Suivant')
  )
  check('la suite s’ouvre aussi dans VLC', sentTo(fixture, '/api/media-link').at(-1).id === 102)
  await phoneBack(page)
  check('dessous, le lecteur propose de reprendre', await appears(button(page, 'Reprendre ici')))
  await expectSoundLayout(page, 'lecteur-arrete')
})

scenario('feuille VLC rechargée', { ...PLAYER, video: 'none' }, async ({ page, fixture }) => {
  await zapp(page, 'launch', EPISODE, 'phone')
  await sheet(page).getByRole('link', { name: 'Ouvrir dans VLC' }).waitFor()
  check(
    'l’adresse n’est pas dans l’historique',
    !(await page.evaluate(() => JSON.stringify(history.state))).includes('/media/')
  )
  await page.reload()
  check('rechargée, la page revient sans la feuille', await appears(button(page, 'Menu')))
  await vanishes(sheet(page))
  check('… et reste utilisable', await button(page, 'Menu').isEnabled())
  await page.goForward()
  check('Suivant ne rouvre pas une feuille vide', await vanishes(sheet(page)))
  await zapp(page, 'openInVlc', EPISODE.next)
  const link = sheet(page).getByRole('link', { name: 'Ouvrir dans VLC' })
  check('elle se rouvre avec un lien neuf', await appears(link))
  check('… demandé au PC', sentTo(fixture, '/api/media-link').length === 2)
})

scenario('lecteur rechargé', PLAYER, async ({ page }) => {
  await zapp(page, 'launch', FILM, 'phone')
  await playing(page)
  await page.reload()
  check('rien ne joue, et la page le dit', await appears(page.getByText(/^Rien ne joue/)))
  await expectSoundLayout(page, 'lecteur-vide')
  await button(page, 'Fermer').click()
  check('on en sort', await appears(button(page, 'Menu')))
})

scenario('programme en cours', { path: '/gallery', clock: true }, async ({ page }) => {
  const bar = page.getByRole('button', { name: /^1 ?Chaîne Une/ }).locator('[style*="width"]')
  const width = () => bar.evaluate((el) => parseFloat(el.style.width))
  await bar.waitFor()
  const before = await width()
  await page.clock.runFor(10 * 60_000)
  const after = await width()
  check('la barre avance seule', before > 20 && after - before > 20, `${before} % puis ${after} %`)
  const empty = page.getByRole('button', { name: /^3 ?Durée nulle/ })
  check(
    'sans durée, pas de barre',
    (await empty.count()) === 1 && (await empty.locator('[style]').count()) === 0
  )
})

scenario('choix de l’écran', { fixture: { tvOnline: false } }, async ({ page, fixture }) => {
  await button(page, 'Écran de lecture : PC').click()
  await sheet(page).waitFor()
  check(
    'la TV éteinte dit quoi faire',
    await appears(sheet(page).getByText('Hors ligne. Ouvre Zapp sur la TV.'))
  )
  check(
    'le PC est coché',
    (await sheet(page).locator('[aria-pressed="true"]').textContent()).startsWith('PC')
  )
  await expectSoundLayout(page, 'ecrans-tv-eteinte')
  await sheet(page)
    .getByRole('button', { name: /^Ce téléphone/ })
    .click()
  check('le choix ferme la feuille', await vanishes(sheet(page)))
  check('le bouton du haut suit', await appears(button(page, 'Écran de lecture : Téléphone')))
  check(
    'le choix est retenu',
    (await page.evaluate(() => localStorage.getItem('tv2026_target'))) === 'phone'
  )
  fixture.sse('tizen', {
    online: true,
    lastSeenAt: Date.now(),
    player: { active: false, state: 'idle' }
  })
  await page.reload()
  check(
    '… et la page rechargée le garde',
    await appears(button(page, 'Écran de lecture : Téléphone'))
  )
})

scenario('lecture en cours', {}, async ({ page, fixture }) => {
  await page.getByText('En lecture sur la TV').waitFor()
  await button(page, 'Pause').click()
  check('la pause se voit', await appears(page.getByText('En pause sur la TV')))
  const sent = fixture.calls.filter((c) => c.path === '/api/player').map((c) => c.body)
  check(
    'elle part vers la TV, une fois',
    JSON.stringify(sent) === JSON.stringify([{ action: 'toggle', target: 'samsung' }]),
    JSON.stringify(sent)
  )
  const pc = { state: 'playing', title: 'Trois Sommets', positionSecs: 10, durationSecs: 6000 }
  fixture.sse('player', pc)
  await page.waitForTimeout(100)
  check('la TV passe avant le PC', await page.getByText('En pause sur la TV').isVisible())
  fixture.sse('tizen', {
    online: false,
    lastSeenAt: null,
    player: { active: false, state: 'idle' }
  })
  check('puis le PC', await appears(page.getByText('En lecture sur le PC')))
  await page.getByRole('button', { name: /^Trois Sommets.*sur le PC/ }).click()
  check('toucher le titre ouvre la télécommande', await appears(button(page, 'Retour')))
  await phoneBack(page)
  fixture.sse('player', { ...pc, state: 'idle', title: null })
  check(
    'sans lecture, la ligne disparaît',
    await vanishes(page.getByRole('button', { name: /^Trois Sommets.*sur le PC/ }))
  )
  await capture(page, 'accueil-sans-lecture')
})

scenario(
  'lancement attendu',
  { path: '/gallery-pending', fixture: { empty: true } },
  async ({ page }) => {
    check('le bas l’annonce', await appears(page.getByText('Lancement sur la TV…')))
    await capture(page, 'lancement')
  }
)

scenario(
  'commande refusée',
  { fixture: { failing: ['/api/player'] }, allowErrors: /500/ },
  async ({ page }) => {
    await button(page, 'Pause').click()
    check('le message du PC s’affiche', await appears(page.getByText('Erreur interne.')))
    check('le bouton resert', await button(page, 'Pause').isEnabled())
    await capture(page, 'message')
  }
)

scenario('PC injoignable', { allowErrors: /ERR_|Failed to load/ }, async ({ page, fixture }) => {
  const banner = page.getByText('PC injoignable. Nouvelle tentative…')
  await page.getByText('En lecture sur la TV').waitFor()
  // Tout l'accueil d'abord : un bloc coupé en route a son propre « Réessayer ».
  await page.getByRole('heading', { name: 'Pour toi' }).waitFor()
  await page.getByRole('heading', { name: 'En direct' }).waitFor()
  check('pas de bandeau tant que tout va bien', !(await banner.isVisible()))
  await fixture.pause()
  check('le bandeau s’affiche', await appears(banner))
  await expectSoundLayout(page, 'pc-injoignable')
  const tries = gets(fixture, '/api/state').length
  const retry = button(page, 'Réessayer')
  const { height } = await retry.boundingBox()
  check('« Réessayer » se touche', height >= 44, String(height))
  await fixture.resume()
  await retry.click()
  check(
    '« Réessayer » relit le PC tout de suite',
    await received(() => gets(fixture, '/api/state').length > tries)
  )
  check('il part au retour du PC', await vanishes(banner))
})

scenario('animations réduites', { reducedMotion: 'reduce' }, async ({ page }) => {
  await button(page, 'Menu').click()
  await sheet(page).waitFor()
  const name = await sheet(page).evaluate((el) => getComputedStyle(el).animationName)
  check('la feuille s’ouvre sans animation', name === 'none', name)
  const zoom = await page.locator('meta[name="viewport"]').getAttribute('content')
  check('le zoom reste permis', !/maximum-scale|user-scalable/.test(zoom), zoom)
})

// --- Déroulement. ---
// --- Fiches et Mes titres. ---
const openMine = async (page, tab) => {
  await button(page, 'Mes titres').click()
  if (tab) await button(page, tab).click()
}
const card = (page, name) => page.locator('main').getByRole('button', { name }).first()
const seasonChip = (page, n) => page.getByRole('button', { name: new RegExp(`^Saison ${n}`) })
const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true })
const scrollTop = (page) => page.evaluate(() => document.querySelector('main').scrollTop)
const scrollDown = (page, to) =>
  page.evaluate((y) => {
    const main = document.querySelector('main')
    main.scrollTop = y ?? main.scrollHeight
    return main.scrollTop
  }, to)
const gets = (fixture, path) => fixture.calls.filter((c) => c.path === path).map((c) => c.query)
/** Retient les réponses de `url` jusqu'à l'appel de la fonction rendue. */
async function hold(page, url) {
  let release
  const released = new Promise((done) => (release = done))
  await page.route(url, async (route) => {
    await released
    await route.continue().catch(() => {})
  })
  return release
}
/** La page telle quelle, puis son bas. */
async function shots(page, name) {
  await noToast(page)
  await expectSoundLayout(page, name)
  const scrolls = await page.evaluate(() => {
    const main = document.querySelector('main')
    return main.scrollHeight > main.clientHeight + 1
  })
  if (!scrolls) return
  await scrollDown(page)
  report(`${nameOf(page)} : bas de page, aucun recouvrement`, await findOverlaps(page))
  await capture(page, `${name}-bas`)
  await scrollDown(page, 0)
}

for (const longTitles of [false, true]) {
  const kind = longTitles ? 'longs' : 'courts'
  for (const size of SIZES) {
    const options = { size, fixture: { longTitles, tvPlaying: false } }
    scenario(`fiches, titres ${kind}`, options, async ({ page }) => {
      await openMine(page)
      await page.getByText('Épisode suivant', { exact: true }).waitFor()
      await shots(page, `mes-titres-en-cours-${kind}`)
      // « Marée noire » n'est ni sur le PC ni en file : tous ses boutons sont là.
      await card(page, longTitles ? /38:05|Reste 1 h 02/ : /^Marée noire/).click()
      await button(page, 'Autre écran').waitFor()
      await shots(page, `film-${kind}`)
      await button(page, 'Retour').click()
      await card(page, /Reste 23 min/).click()
      await page.getByText('Saison 2').first().waitFor()
      await shots(page, `serie-${kind}`)
      await seasonChip(page, 1).click()
      await page.getByRole('button', { name: /Télécharger la saison 1/ }).click()
      await page.getByText('Télécharger 6 épisodes ?').waitFor()
      await shots(page, `serie-confirmation-${kind}`)
      await button(page, 'Retour').click()
      await button(page, 'Favoris').click()
      await page.getByText('Indisponible').waitFor()
      await shots(page, `mes-titres-favoris-${kind}`)
      await button(page, 'Bibliothèque').click()
      await page.getByText('Autres fichiers').waitFor()
      await shots(page, `mes-titres-bibliotheque-${kind}`)
      await card(page, /1,4 Go/).click()
      await button(page, 'Autre écran').waitFor()
      await shots(page, `fichier-film-${kind}`)
      await button(page, 'Retour').click()
      await card(page, /2 épisodes/).click()
      await button(page, 'Autre écran').waitFor()
      await shots(page, `fichier-serie-${kind}`)
      await button(page, 'Retour').click()
      await card(page, /Enregistrement/).click()
      await sheet(page).waitFor()
      await shots(page, `fichier-ecran-${kind}`)
    })
  }
}

scenario('deux films n° 7', { fixture: { tvPlaying: false } }, async ({ page, fixture }) => {
  await openMine(page)
  await card(page, /^Marée noire/).click()
  check('la fiche est celle de « b »', await appears(heading(page, 'Marée noire')))
  check(
    'le PC est interrogé avec la source',
    JSON.stringify(gets(fixture, '/api/movie')[0]) ===
      '{"id":"7","sourceId":"b","source":"master"}',
    JSON.stringify(gets(fixture, '/api/movie'))
  )
  await button(page, 'Reprendre à 38:05 sur la TV').click()
  check(
    'le bon film part sur la TV',
    await received(() => sentTo(fixture, '/api/play')[0]?.sourceId === 'b')
  )
  await button(page, 'Depuis le début').click()
  check(
    '« Depuis le début » le dit au PC',
    await received(() => sentTo(fixture, '/api/play')[1]?.fromStart === true)
  )
})

scenario('fiche d’un film', { fixture: { tvPlaying: false } }, async ({ page, fixture }) => {
  await openMine(page, 'Favoris')
  await card(page, /^La Marée haute/).click()
  await heading(page, 'La Marée haute').waitFor()
  check('déjà sur le PC, rien à télécharger', (await button(page, 'Télécharger').count()) === 0)
  check('elle le dit', await appears(page.getByText('Sur le PC', { exact: true })))

  const favorite = button(page, 'Favori')
  check('déjà en favori', (await favorite.getAttribute('aria-pressed')) === 'true')
  await favorite.click()
  check(
    'retiré, dans sa source',
    (await until(page, () => document.querySelector('[aria-pressed="false"]'))) &&
      (await received(() => sentTo(fixture, '/api/favorite')[0]?.sourceId === 'a'))
  )

  await button(page, 'Autre écran').click()
  await sheet(page).getByRole('button', { name: /^PC/ }).click()
  check('le grand bouton nomme le PC', await appears(button(page, 'Reprendre à 38:05 sur le PC')))
})

scenario('choix de la version', { fixture: { tvPlaying: false } }, async ({ page, fixture }) => {
  await button(page, 'Films').click()
  await card(page, /^Trois Sommets/).click()
  const version = (name) => page.getByRole('group', { name: 'Version' }).getByText(name)
  await version('FR · 4K').waitFor()
  check(
    'la carte demande la copie regardée en dernier',
    gets(fixture, '/api/movie')[0].latest === '1'
  )
  await version('VOSTFR · HD').click()
  check(
    'l’autre copie s’ouvre, celle-là et pas une autre',
    await received(() =>
      gets(fixture, '/api/movie').some((q) => q.id === '88' && q.latest === undefined)
    )
  )
  await page
    .getByRole('group', { name: 'Version' })
    .getByRole('button', { name: 'VOSTFR · HD', pressed: true })
    .waitFor()
  await button(page, 'Télécharger').click()
  check(
    'et c’est elle qui part',
    await received(() => sentTo(fixture, '/api/download')[0]?.id === 88)
  )
  await button(page, 'Retour').click()
  check('Retour mène à la liste', await appears(card(page, /^Contre-marée 1 /)))
})

scenario(
  'téléchargement d’un film',
  { fixture: { tvPlaying: false } },
  async ({ page, fixture }) => {
    await openMine(page)
    await card(page, /^Marée noire/).click()
    const release = await hold(page, '**/api/download')
    await button(page, 'Télécharger').click()
    check('envoi en cours', await appears(button(page, 'Envoi…')))
    release()
    check('puis en file', await appears(page.getByText('En file', { exact: true })))
    check(
      'un film, dans sa source',
      JSON.stringify(sentTo(fixture, '/api/download')) ===
        '[{"kind":"movie","id":7,"sourceId":"b"}]'
    )
  }
)

scenario(
  'favori refusé',
  { fixture: { tvPlaying: false, failing: ['/api/favorite'] }, allowErrors: /500/ },
  async ({ page }) => {
    await openMine(page)
    await card(page, /^Marée noire/).click()
    await button(page, 'Favori').click()
    check('le refus est dit', await appears(page.getByText('Erreur interne.')))
    check(
      'l’étoile revient',
      (await button(page, 'Favori').getAttribute('aria-pressed')) === 'false'
    )
  }
)

scenario('fiche d’une série', { fixture: { tvPlaying: false } }, async ({ page, fixture }) => {
  await openMine(page)
  await card(page, /^Les Hauts Plateaux/).click()
  await heading(page, 'Les Hauts Plateaux').waitFor()
  check(
    'ouverte sur la saison et l’épisode à reprendre',
    (await appears(button(page, 'Reprendre l’épisode 4 sur la TV'))) &&
      (await seasonChip(page, 2).getAttribute('aria-pressed')) === 'true'
  )
  check('une saison toute vue le dit', await appears(button(page, 'Saison 1, vue')))
  check('pas une saison entamée', (await button(page, 'Saison 2').count()) === 1)
  check(
    'l’épisode sur le PC le dit',
    (await page.getByText('Sur le PC : l’épisode 5').count()) === 1
  )
  check('l’épisode en file le dit', (await page.getByText('En file : l’épisode 3').count()) === 1)

  const download = button(page, 'Télécharger l’épisode 2, Neige de juin')
  const box = await download.boundingBox()
  check('un bouton de 44 px par épisode', box.width >= 44 && box.height >= 44)
  const release = await hold(page, '**/api/download')
  await download.click()
  check('envoi en cours', await appears(button(page, 'Envoi de l’épisode 2, Neige de juin')))
  release()
  check('puis en file', await appears(page.getByText('En file : l’épisode 2')))
  check(
    'cet épisode seul',
    JSON.stringify(sentTo(fixture, '/api/download')) ===
      '[{"kind":"series","id":202,"seriesId":3,"sourceId":"a"}]',
    JSON.stringify(sentTo(fixture, '/api/download'))
  )
  await page.unroute('**/api/download')

  await page.getByRole('button', { name: /^2 Neige de juin/ }).click()
  check(
    'la ligne lance l’épisode, avec la suite',
    await received(() => {
      const body = sentTo(fixture, '/api/play')[0]
      return body?.id === 202 && body.nextEp?.payload.id === 203 && body.sourceId === 'a'
    })
  )

  await seasonChip(page, 1).click()
  await page.getByRole('button', { name: /Télécharger la saison 1 \(6 épisodes\)/ }).click()
  check('au-delà de trois, on confirme', await appears(page.getByText('Télécharger 6 épisodes ?')))
  check('rien n’est parti', sentTo(fixture, '/api/download').length === 1)
  await button(page, 'Annuler').click()
  await page.getByRole('button', { name: /Télécharger la saison 1/ }).click()
  await button(page, 'Télécharger').click()
  check(
    'le PC reçoit la saison',
    await received(() => sentTo(fixture, '/api/download')[1]?.kind === 'season')
  )
  check('il dit combien', await appears(page.getByText('6 épisodes ajoutés à la file')))
  check(
    'la saison est en file',
    await appears(page.getByText('Saison 1 : tout est sur le PC ou en file.'))
  )

  await button(page, 'Retour').click()
  await card(page, /^Les Hauts Plateaux/).waitFor()
  await page.goForward()
  check(
    'en revenant, la saison choisie est gardée',
    (await seasonChip(page, 1).getAttribute('aria-pressed')) === 'true'
  )
})

scenario(
  'saison refusée en cours de route',
  { fixture: { tvPlaying: false, seasonStops: true }, allowErrors: /400/ },
  async ({ page, fixture }) => {
    await openMine(page)
    await card(page, /^Les Hauts Plateaux/).click()
    await seasonChip(page, 1).click()
    const asked = gets(fixture, '/api/series').length
    await page.getByRole('button', { name: /Télécharger la saison 1 \(6 épisodes\)/ }).click()
    await button(page, 'Télécharger').click()
    check('le refus est dit', await appears(page.getByText('Aucun identifiant IPTV configuré.')))
    check('la fiche est relue', await received(() => gets(fixture, '/api/series').length > asked))
    check(
      'ce qui est parti le dit',
      (await appears(page.getByText('En file : l’épisode 1'))) &&
        (await appears(
          page.getByRole('button', { name: /Télécharger la saison 1 \(4 épisodes\)/ })
        ))
    )
  }
)

scenario(
  'envoi gardé en quittant la fiche',
  { fixture: { tvPlaying: false } },
  async ({ page }) => {
    await openMine(page)
    await card(page, /^Les Hauts Plateaux/).click()
    await heading(page, 'Les Hauts Plateaux').waitFor()
    const release = await hold(page, '**/api/download')
    await button(page, 'Télécharger l’épisode 2, Neige de juin').click()
    await button(page, 'Retour').click()
    await card(page, /^Les Hauts Plateaux/).click()
    check(
      'toujours en cours au retour',
      await appears(button(page, 'Envoi de l’épisode 2, Neige de juin'))
    )
    release()
    check('puis en file', await appears(page.getByText('En file : l’épisode 2')))
  }
)

scenario(
  'bibliothèque sans NAS',
  { fixture: { tvPlaying: false, pcOnly: true } },
  async ({ page }) => {
    await openMine(page, 'Bibliothèque')
    await page.getByText('Autres fichiers').waitFor()
    check('aucun filtre de provenance', (await button(page, 'NAS').count()) === 0)
    check('ni Téléchargés', (await button(page, 'Téléchargés').count()) === 0)
    check('le tri reste', (await button(page, 'A→Z').count()) === 1)
  }
)

scenario(
  'saison rechoisie quand la reprise a changé',
  { fixture: { tvPlaying: false } },
  async ({ page }) => {
    await openMine(page)
    await card(page, /^Les Hauts Plateaux/).click()
    await heading(page, 'Les Hauts Plateaux').waitFor()
    const season = (n) => seasonChip(page, n).getAttribute('aria-pressed')
    check('d’abord la saison 2', (await season(2)) === 'true')
    // Un appui d’avant ne doit pas cacher ce qui a été regardé ensuite.
    await seasonChip(page, 2).click()
    await button(page, 'Retour').click()
    // Depuis, la saison 1 a été reprise sur la TV.
    await page.route('**/api/series?**', async (route) => {
      const reply = await route.fetch()
      const data = await reply.json()
      for (const s of data.seasons) {
        for (const e of s.episodes) Object.assign(e, { resumeSecs: 0, watched: false })
        if (s.seasonNumber === 1) s.episodes[1].resumeSecs = 300
      }
      await route.fulfill({ response: reply, json: data })
    })
    await page.goForward()
    check(
      'au retour, la saison et l’épisode repris',
      (await appears(button(page, 'Reprendre l’épisode 2 sur la TV'))) &&
        (await season(1)) === 'true'
    )
  }
)

scenario(
  'fichier sans fiche, TV éteinte',
  { fixture: { tvOnline: false, tvPlaying: false }, allowErrors: /409/ },
  async ({ page, fixture }) => {
    await openMine(page, 'Bibliothèque')
    await page.getByRole('button', { name: /^Souvenirs de juillet/ }).click()
    await sheet(page).getByRole('button', { name: /^TV/ }).click()
    check('la TV refuse, le dit', await appears(page.getByText(/La TV est hors ligne\. Ouvre/)))
    check(
      'la feuille garde le fichier',
      await appears(sheet(page).getByText('Souvenirs de juillet'))
    )
    await sheet(page).getByRole('button', { name: /^PC/ }).click()
    check(
      'un autre écran le lance',
      await received(() => {
        const body = sentTo(fixture, '/api/play').at(-1)
        return body?.target === 'pc' && body.type === 'library' && body.id === 4
      })
    )
  }
)

scenario('retour à Mes titres', { fixture: { tvPlaying: false } }, async ({ page, fixture }) => {
  await openMine(page, 'Bibliothèque')
  await page.getByText('Autres fichiers').waitFor()
  await button(page, 'NAS').click()
  check(
    'le NAS seul',
    (await appears(card(page, /^Les Grèves/))) && (await card(page, /^Le Phare/).count()) === 0
  )
  await button(page, 'Tous').click()
  await button(page, 'A→Z').click()
  const height = await scrollDown(page, 200)
  await page.waitForTimeout(100)
  const asked = gets(fixture, '/api/library').length
  await card(page, /2 épisodes/).click()
  await button(page, 'Autre écran').waitFor()
  await button(page, 'Retour').click()
  await page.getByText('Autres fichiers').waitFor()
  check('même hauteur', Math.abs((await scrollTop(page)) - height) <= 1)
  check('même tri', (await button(page, 'A→Z').getAttribute('aria-pressed')) === 'true')
  check('relue', await received(() => gets(fixture, '/api/library').length > asked + 1))
})

scenario('relue après une lecture', {}, async ({ page, fixture }) => {
  await openMine(page)
  await card(page, /^Les Hauts Plateaux/).click()
  await heading(page, 'Les Hauts Plateaux').waitFor()
  const height = await scrollDown(page, 120)
  await page.waitForTimeout(100)
  const asked = gets(fixture, '/api/series').length
  await page.evaluate(() =>
    window.fetch('/api/player', {
      method: 'POST',
      body: JSON.stringify({ action: 'stop', target: 'samsung' })
    })
  )
  check('la fiche est relue', await received(() => gets(fixture, '/api/series').length > asked))
  await page.waitForTimeout(200)
  check('sans perdre la hauteur', Math.abs((await scrollTop(page)) - height) <= 1)
})

scenario('réponse en retard', { fixture: { tvPlaying: false } }, async ({ page }) => {
  await openMine(page)
  const release = await hold(page, '**/api/movie?id=7&sourceId=a&*')
  await card(page, /^La Marée haute/).click()
  await button(page, 'Retour').click()
  await card(page, /^Marée noire/).click()
  await heading(page, 'Marée noire').waitFor()
  release()
  await page.waitForTimeout(300)
  check(
    'la fiche ne change pas de film',
    (await heading(page, 'Marée noire').count()) === 1 &&
      (await heading(page, 'La Marée haute').count()) === 0
  )
})

scenario(
  'lancer depuis Mes titres',
  { fixture: { tvPlaying: false } },
  async ({ page, fixture }) => {
    await openMine(page)
    await page.getByRole('button', { name: /^Ciné Sept/ }).click()
    check(
      'une chaîne part directement',
      await received(() => sentTo(fixture, '/api/play')[0]?.type === 'live')
    )
    await button(page, 'Bibliothèque').click()
    await card(page, /^Souvenirs de juillet/).click()
    await sheet(page).getByRole('button', { name: /^TV/ }).click()
    check(
      'un fichier demande l’écran, puis part',
      await received(() => {
        const body = sentTo(fixture, '/api/play')[1]
        return body?.type === 'library' && body.id === 4 && body.target === 'samsung'
      })
    )
    check('la feuille se ferme', await vanishes(sheet(page)))
    await card(page, /2 épisodes/).click()
    await button(page, 'Regarder S02E05 sur la TV').click()
    check(
      'un épisode de la bibliothèque part avec la suite',
      await received(() => {
        const body = sentTo(fixture, '/api/play')[2]
        return body?.id === 3 && body.nextEp?.payload.id === 6
      })
    )
  }
)

scenario('favori indisponible', { fixture: { tvPlaying: false } }, async ({ page, fixture }) => {
  await openMine(page, 'Favoris')
  await card(page, /^La Dernière Île/).click()
  check('il le dit', await appears(page.getByText('Ce titre n’est plus dans le catalogue.')))
  await button(page, 'Retirer La Dernière Île des favoris').click()
  check('il se retire', await vanishes(page.getByText('La Dernière Île')))
  await button(page, 'Retirer Chaîne Une des favoris').click()
  check('la chaîne aussi', await vanishes(page.getByText('Chaîne Une', { exact: true })))
  check(
    'dans leur source',
    await received(() => sentTo(fixture, '/api/favorite').every((b) => b.sourceId === 'a'))
  )
})

scenario('rien à montrer', { fixture: { empty: true } }, async ({ page }) => {
  await openMine(page)
  check('en cours', await appears(page.getByText(/Rien à reprendre/)))
  await button(page, 'Favoris').click()
  check('favoris', await appears(page.getByText(/Aucun favori/)))
  await button(page, 'Bibliothèque').click()
  check('bibliothèque', await appears(page.getByText(/Aucun fichier/)))
  await expectSoundLayout(page, 'mes-titres-vide')
})

// --- Accueil, Films et Séries. ---
const idle = { fixture: { tvPlaying: false } }

scenario('accueil', { ...idle, video: 'ok' }, async ({ page, fixture }) => {
  await page.getByRole('heading', { name: 'En direct' }).waitFor()
  check(
    'le titre à reprendre, sa saison et son reste',
    (await page.getByText('Saison 2, épisode 4').isVisible()) &&
      (await page.getByText('Il reste 23 min').isVisible())
  )
  check('« Pour toi » dit pourquoi', await page.getByText('Comme Quai 9').isVisible())
  check('le direct dit son programme', await appears(page.getByText('Minuit rue Basse, jusqu’à')))
  await button(page, 'Reprendre').click()
  check(
    'le bouton lance l’épisode, dans sa source',
    await received(() => {
      const body = sentTo(fixture, '/api/play')[0]
      return body?.id === 204 && body.seriesId === 3 && body.sourceId === 'a'
    })
  )
  await button(page, 'Écran de lecture : TV').click()
  await sheet(page)
    .getByRole('button', { name: /^Ce téléphone/ })
    .click()
  await button(page, 'Reprendre').click()
  check(
    'sur le téléphone, à la bonne position',
    await received(() => sentTo(fixture, '/api/hls/start')[0]?.startSecs === 1752)
  )
  await button(page, 'Fermer').click()
  await button(page, 'Écran de lecture : Téléphone').click()
  await sheet(page).getByRole('button', { name: /^TV/ }).click()
  await button(page, 'Ouvrir la fiche : Les Hauts Plateaux').click()
  check('l’affiche ouvre la fiche', await appears(heading(page, 'Les Hauts Plateaux')))
  await button(page, 'Retour').click()
  await card(page, /^Marée noire/).click()
  check('une suggestion ouvre sa fiche', await appears(heading(page, 'Marée noire')))
  check(
    '… dans sa source',
    gets(fixture, '/api/movie').some((q) => q.id === '7' && q.sourceId === 'b')
  )
  await button(page, 'Retour').click()
  await page.getByRole('button', { name: /^Ciné Sept/ }).click()
  check(
    'la dernière chaîne se lance',
    await received(() => sentTo(fixture, '/api/play')[1]?.type === 'live')
  )
})

scenario(
  'accueil, un bloc en échec',
  { fixture: { tvPlaying: false, failing: ['/api/for-you'] }, allowErrors: /500/ },
  async ({ page }) => {
    await page.getByRole('heading', { name: 'En direct' }).waitFor()
    check('il propose de réessayer', await appears(button(page, 'Réessayer')))
    check('les autres sont là', await button(page, 'Reprendre').isVisible())
    await expectSoundLayout(page, 'accueil-echec')
  }
)

scenario('accueil vide', { fixture: { empty: true } }, async ({ page }) => {
  check('il dit quoi faire', await appears(page.getByText(/Rien à reprendre/)))
  check('sans bloc vide', (await page.locator('main h2').count()) === 0)
  await button(page, 'Films').click()
  check('catalogue vide', await appears(page.getByText(/Le catalogue est vide/)))
  await expectSoundLayout(page, 'films-vide')
})

const columns = (page) =>
  page.evaluate(() => {
    const grid = document.querySelector('main .grid')
    return window.getComputedStyle(grid).gridTemplateColumns.split(' ').length
  })

for (const longTitles of [false, true]) {
  const kind = longTitles ? 'longs' : 'courts'
  for (const size of SIZES) {
    const options = { size, fixture: { longTitles, tvPlaying: false } }
    scenario(`films, titres ${kind}`, options, async ({ page }) => {
      await button(page, 'Films').click()
      await page.locator('main .grid button').first().waitFor()
      const expected = { 320: 3, 390: 3, 430: 4, 844: 5 }[size.width]
      check(`${expected} colonnes`, (await columns(page)) === expected)
      check(
        'la catégorie se lit en entier',
        await page
          .getByText('Toutes les catégories')
          .evaluate((el) => el.scrollWidth <= el.clientWidth)
      )
      await expectSoundLayout(page, `films-${kind}`)
      await scrollDown(page, 1500)
      await button(page, 'Remonter en haut').waitFor()
      await expectSoundLayout(page, `films-defile-${kind}`)
    })
  }
}

/** Fait défiler jusqu'à ce que la dernière page soit là, ou abandonne. */
async function scrollToEnd(page, done) {
  for (let step = 0; step < 40 && !done(); step++) {
    await scrollDown(page)
    await page.waitForTimeout(80)
  }
  await page.waitForTimeout(200)
  await scrollDown(page)
  await page.waitForTimeout(100)
}
const browsed = (fixture) => gets(fixture, '/api/browse').map((q) => q.page)
const titles = (page) => page.locator('main .grid button')

scenario('films, chargement continu', idle, async ({ page, fixture }) => {
  await button(page, 'Films').click()
  await titles(page).first().waitFor()
  await scrollToEnd(page, () => browsed(fixture).includes('5'))
  check(
    'chaque page une fois, puis plus rien',
    browsed(fixture).join() === '1,2,3,4,5',
    browsed(fixture).join()
  )
  const rendered = await titles(page).count()
  check('seuls les titres proches sont rendus', rendered < 60, `${rendered} sur 129`)
  const last = card(page, /^Contre-marée 126(?!\d)/)
  check('le dernier titre est là', await appears(last))
  const top = await button(page, 'Remonter en haut').boundingBox()
  const bottom = await last.boundingBox()
  check('le bouton ne le couvre pas', top.y >= bottom.y + bottom.height)
  await capture(page, 'films-fin')

  const height = await scrollDown(page, 3200)
  await page.waitForTimeout(150)
  const seen = await titles(page).allTextContents()
  await titles(page)
    .nth(Math.floor(seen.length / 2))
    .click()
  await button(page, 'Autre écran').waitFor()
  await button(page, 'Retour').click()
  await titles(page).first().waitFor()
  await until(page, (y) => Math.abs(document.querySelector('main').scrollTop - y) < 2, height)
  check(
    'au retour, la même hauteur',
    Math.abs((await scrollTop(page)) - height) <= 1,
    `${height} puis ${await scrollTop(page)}`
  )
  await page.waitForTimeout(150)
  check('… les mêmes titres', (await titles(page).allTextContents()).join() === seen.join())
  check('… sans rien redemander', browsed(fixture).length === 5, browsed(fixture).join())
  await button(page, 'Remonter en haut').click()
  check('remonter', (await scrollTop(page)) === 0 && (await appears(card(page, /^La Marée haute/))))
})

scenario(
  'films, page en échec',
  { ...idle, allowErrors: /ERR_|Failed to load/ },
  async ({ page, fixture }) => {
    await page.route(/api\/browse.*[?&]page=2&/, (route) => route.abort(), { times: 1 })
    await button(page, 'Films').click()
    await titles(page).first().waitFor()
    await scrollDown(page)
    check('il propose de réessayer', await appears(button(page, 'Réessayer')))
    check('ce qui est chargé reste', await appears(card(page, /^Contre-marée 26(?!\d)/)))
    await button(page, 'Réessayer').click()
    check('la suite arrive', await received(() => browsed(fixture).includes('2')))
    check('sans message', await vanishes(button(page, 'Réessayer')))
  }
)

scenario('films, filtres et catégorie', idle, async ({ page, fixture }) => {
  const last = () => gets(fixture, '/api/browse').at(-1)
  await button(page, 'Films').click()
  await titles(page).first().waitFor()
  await button(page, 'Catégorie : Toutes les catégories').click()
  await sheet(page).getByRole('searchbox').fill('comed')
  check(
    'la recherche ignore les accents',
    (await sheet(page)
      .getByRole('button', { name: /^Drame/ })
      .count()) === 0
  )
  await expectSoundLayout(page, 'films-categories')
  await sheet(page)
    .getByRole('button', { name: /^Comédie/ })
    .click()
  check('la feuille se ferme', await vanishes(sheet(page)))
  await button(page, 'VF').click()
  await button(page, 'ST FR').click()
  await page.getByRole('combobox', { name: 'Trier' }).selectOption('name:asc')
  check(
    'les filtres partent au PC',
    await received(() => {
      const q = last()
      return q?.categoryId === '22' && q.audio === 'fr' && q.subFr === '1' && q.sortBy === 'name'
    })
  )
  await button(page, 'Séries').click()
  check(
    'les séries ont les leurs',
    await appears(button(page, 'Catégorie : Toutes les catégories'))
  )
  check(
    '… triées à leur façon',
    await received(() => last()?.kind === 'series' && last().sortBy === 'lastModified')
  )
  await titles(page).first().waitFor()
  await expectSoundLayout(page, 'series')
  await button(page, 'Films').click()
  check('les films les retrouvent', await appears(button(page, 'Catégorie : Comédie')))
  check('… VF comprise', (await button(page, 'VF').getAttribute('aria-pressed')) === 'true')
})

/** Le titre de la première rangée visible, et l'écart entre son haut et celui du contenu. */
const firstSeen = (page) =>
  page.evaluate(() => {
    const top = document.querySelector('main').getBoundingClientRect().top
    const card = [...document.querySelectorAll('main .grid button')].find(
      (b) => b.getBoundingClientRect().bottom > top
    )
    return card?.textContent ?? ''
  })
/** La rangée de `title` touche le haut du contenu. */
const stillFirst = (page, title) =>
  until(
    page,
    (wanted) => {
      const top = document.querySelector('main').getBoundingClientRect().top
      return [...document.querySelectorAll('main .grid button')].some((b) => {
        const r = b.getBoundingClientRect()
        return b.textContent === wanted && r.bottom > top - 14 && r.top <= top + 1
      })
    },
    title
  )

/** Charge trois pages et s'arrête au milieu d'une rangée. */
async function readFarDown(page, fixture) {
  await button(page, 'Films').click()
  await titles(page).first().waitFor()
  await scrollToEnd(page, () => browsed(fixture).includes('3'))
  await scrollDown(page, 2600)
  await page.waitForTimeout(200)
}

scenario('films, rotation', idle, async ({ page, fixture }) => {
  await readFarDown(page, fixture)
  const title = await firstSeen(page)
  await page.setViewportSize(SIZES[3])
  check(
    'couché, le premier titre visible reste',
    await stillFirst(page, title),
    `${title} puis ${await firstSeen(page)}`
  )
  await page.waitForTimeout(200)
  await page.setViewportSize(PHONE)
  check(
    'debout de nouveau aussi',
    await stillFirst(page, title),
    `${title} puis ${await firstSeen(page)}`
  )
})

scenario('films, mise à jour du catalogue', idle, async ({ page, fixture }) => {
  await readFarDown(page, fixture)
  const title = await firstSeen(page)
  const asked = browsed(fixture)
  const refresh = { target: 'movie', step: null, summary: null, error: null }
  fixture.sse('refresh', { ...refresh, running: true, finishedAt: null })
  await page.waitForTimeout(300)
  check('rien pendant la mise à jour', browsed(fixture).length === asked.length)
  fixture.addMovies(3)
  fixture.sse('refresh', { ...refresh, running: false, finishedAt: Date.now() })
  const again = asked.map((_, i) => String(i + 1)).join()
  check(
    'à la fin, autant de pages sont relues, une fois',
    await received(() => browsed(fixture).slice(asked.length).join().startsWith(again)),
    browsed(fixture).join()
  )
  await page.waitForTimeout(400)
  check(
    'le même titre reste à l’écran',
    await stillFirst(page, title),
    `${title} puis ${await firstSeen(page)}`
  )
})

scenario(
  'films, catégories de deux sources',
  { fixture: { tvPlaying: false, mix: true } },
  async ({ page, fixture }) => {
    await button(page, 'Films').click()
    await titles(page).first().waitFor()
    const open = async (name) => {
      await button(page, `Catégorie : ${name}`).click()
      await sheet(page).waitFor()
    }
    await open('Toutes les catégories')
    const row = (name) => sheet(page).getByRole('button', { name })
    check(
      'chaque ligne nomme sa source',
      (await appears(row(/^Aventure.*Principale/))) && (await appears(row(/^Jeunesse.*Secondaire/)))
    )
    await row(/^Jeunesse/).click()
    check(
      'la demande dit la source de la catégorie',
      await received(() => {
        const q = gets(fixture, '/api/browse').at(-1)
        return q?.categoryId === '1' && q.categorySource === 'b' && q.source === 'mix'
      })
    )
    check(
      'ses titres seuls',
      (await appears(card(page, /^Marée noire/))) && (await titles(page).count()) === 1
    )
    await open('Jeunesse')
    check(
      'une seule ligne choisie',
      (await sheet(page).locator('[aria-pressed="true"]').count()) === 1
    )
    await expectSoundLayout(page, 'films-categories-sources')
  }
)

scenario(
  'accueil, favorites en échec',
  { fixture: { tvPlaying: false, failing: ['/api/favorites'] }, allowErrors: /500/ },
  async ({ page }) => {
    await page.getByRole('button', { name: /^Ciné Sept/ }).waitFor()
    check('pas d’étoile vide', (await page.getByRole('button', { name: /favoris$/ }).count()) === 0)
  }
)

// Le PC ne sait pas lancer un épisode sans sa série : la page ne le propose pas.
scenario('accueil, reprise d’un épisode sans série', idle, async ({ page, fixture }) => {
  await page.route('**/api/resume', async (route) => {
    const data = await (await route.fetch()).json()
    data.items[0].seriesId = null
    await route.fulfill({ json: data })
  })
  await page.reload()
  check(
    'le titre suivant prend sa place',
    await appears(button(page, 'Ouvrir la fiche : Marée noire'))
  )
  check('rien ne propose de le lire', !(await page.getByText('Les Hauts Plateaux').count()))
  await button(page, 'Mes titres').click()
  await page.getByRole('button', { name: /^Marée noire/ }).waitFor()
  check(
    '… ni dans Mes titres',
    !(await page.getByRole('button', { name: /^Les Hauts Plateaux S02E04/ }).count())
  )
  check('aucune lecture demandée', !posts(fixture).includes('/api/play'))
})

scenario(
  'accueil, épisode sans série mais avec son fichier',
  { fixture: { tvPlaying: false, orphanEpisode: true } },
  async ({ page, fixture }) => {
    const card = button(page, 'Lire : Les Veilleurs')
    check('proposé dans Reprendre', await appears(card))
    await button(page, 'Mes titres').click()
    const row = page.getByRole('button', { name: /^Les Veilleurs S01E03/ })
    check('… et dans Mes titres', await appears(row))
    await row.click()
    check(
      'lancé par son fichier, à sa position',
      await received(() => sentTo(fixture, '/api/play').length === 1),
      JSON.stringify(sentTo(fixture, '/api/play'))
    )
    const [sent] = sentTo(fixture, '/api/play')
    check(
      '… comme un fichier de la Bibliothèque',
      sent?.type === 'library' && sent.id === 31 && sent.startSecs === 605 && !sent.seriesId,
      JSON.stringify(sent)
    )
  }
)

scenario(
  'état illisible à l’ouverture',
  { ...idle, allowErrors: /500/ },
  async ({ page, fixture }) => {
    // Le direct va bien : seule la lecture de l'état échoue.
    let down = true
    await page.route('**/api/state', (route) =>
      down ? route.fulfill({ status: 500, json: { error: 'Erreur interne.' } }) : route.continue()
    )
    // La première page est quittée d'abord : ses demandes en route ne comptent pas.
    await page.goto('about:blank')
    const from = fixture.calls.length
    const since = (path) => fixture.calls.slice(from).filter((c) => c.path === path)
    await page.goto(`${fixture.url}/`)
    await button(page, 'Réessayer').waitFor()
    check('« Pour toi » le dit', await page.getByText('Erreur interne.').first().isVisible())
    check('… sans demander avec une source supposée', since('/api/for-you').length === 0)
    await button(page, 'Films').click()
    check('les films aussi', await appears(button(page, 'Réessayer')))
    check(
      '… sans attente sans fin',
      (await page.getByRole('status', { name: 'Chargement' }).count()) === 0
    )
    await expectSoundLayout(page, 'films-sans-etat')
    check('rien n’est demandé', since('/api/browse').length === 0)
    down = false
    await button(page, 'Réessayer').click()
    check('puis les titres arrivent', await appears(titles(page).first()))
  }
)

// --- Direct, guide et recherche. ---
const refsAsked = (fixture) =>
  fixture.calls.filter((c) => c.path === '/api/live/now').map((c) => c.refs)
const starred = (page) => page.locator('main').getByRole('button', { name: /favoris$/ })
const openSearch = (page) => page.getByRole('button', { name: /^Rechercher :/ }).click()
const field = (page) => page.getByRole('searchbox', { name: 'Rechercher' })

scenario('direct', idle, async ({ page, fixture }) => {
  await button(page, 'Direct').click()
  check(
    'les favorites d’abord, avec leur programme',
    await appears(page.getByText('Le grand journal'))
  )
  check(
    'en cours, l’onglet',
    (await button(page, 'Favorites').getAttribute('aria-pressed')) === 'true'
  )
  check(
    'on ne demande que les chaînes affichées, par source et id',
    refsAsked(fixture).length === 1 && refsAsked(fixture)[0].join() === 'a:201,a:207,a:212,a:204',
    JSON.stringify(refsAsked(fixture))
  )
  await button(page, 'Toutes').click()
  check('toutes, avec leur numéro', await appears(page.getByRole('button', { name: /^12 ?Sport/ })))
  await button(page, 'Retirer Chaîne Une des favoris').click()
  check('l’étoile se retire', await appears(button(page, 'Ajouter Chaîne Une aux favoris')))
  await page.getByRole('combobox', { name: 'Trier' }).selectOption('name:asc')
  check(
    'le tri A→Z part au PC',
    await received(() => gets(fixture, '/api/browse').some((q) => q.sortBy === 'name'))
  )
  await page
    .getByRole('button', { name: /^(?!Autre écran).*Sport Douze/ })
    .first()
    .click()
  check(
    'la chaîne se lance en direct, dans sa source',
    await received(() => {
      const body = sentTo(fixture, '/api/play')[0]
      return body?.type === 'live' && body.id === 212 && body.sourceId === 'a'
    })
  )
})

scenario(
  'deux sources, la même chaîne',
  { fixture: { tvPlaying: false, mix: true } },
  async ({ page, fixture }) => {
    await button(page, 'Direct').click()
    await button(page, 'Toutes').click()
    const other = page.getByRole('button', { name: /^1 ?Chaîne Une ?Secondaire/ })
    check('celle de l’autre source la nomme', await appears(other))
    check(
      'pas celle de la principale',
      (await page.getByRole('button', { name: /^1 ?Chaîne Une/ }).count()) === 2 &&
        (await page.getByText('Secondaire', { exact: true }).count()) === 1
    )
    await page
      .getByText(/jusqu’à/)
      .last()
      .waitFor()
    await expectSoundLayout(page, 'direct-deux-sources')
    await other.click()
    check(
      'c’est bien elle qui part',
      await received(() => sentTo(fixture, '/api/play')[0]?.sourceId === 'b')
    )
    await openSearch(page)
    await field(page).fill('Chaîne Une')
    check(
      'la recherche aussi la nomme',
      await appears(page.getByRole('button', { name: /^Chaîne Une ?Secondaire/ }))
    )
  }
)

scenario('films, langue et note sur l’affiche', { ...idle, size: SIZES[0] }, async ({ page }) => {
  await button(page, 'Films').click()
  const shown = card(page, /^La Marée haute/)
  await shown.waitFor()
  check(
    'langue et note',
    /VF.*★ 7,8/.test(await shown.innerText().then((t) => t.replace(/\s+/g, ' ')))
  )
  const unknown = await card(page, /^Minuit rue Basse/).innerText()
  check('sans langue connue, la note seule', !/V[FO]/.test(unknown) && unknown.includes('★ 7,8'))
  await openSearch(page)
  await field(page).fill('Contre-marée 6')
  check('la recherche aussi', await appears(card(page, /^Contre-marée 6 ?.*VOSTFR/)))
  const note = await card(page, /^Contre-marée 6(?!\d)/)
    .getByText(/★/)
    .boundingBox()
  check('la note tient sur une ligne', note.height < 20, `${note.height} px`)
  await expectSoundLayout(page, 'affiche-vostfr')
})

scenario(
  'direct, favorites en échec',
  { fixture: { tvPlaying: false, failing: ['/api/favorites'] }, allowErrors: /500/ },
  async ({ page }) => {
    await button(page, 'Direct').click()
    check('il propose de réessayer', await appears(button(page, 'Réessayer')))
    await button(page, 'Toutes').click()
    await page.getByRole('button', { name: /^(?!Autre écran).*Sport Douze/ }).waitFor()
    check('pas d’étoile vide', (await starred(page).count()) === 0)
  }
)

scenario('programmes en retard', idle, async ({ page }) => {
  // La demande de l'accueil est passée : elle ne compte pas dans celles du Direct.
  await page.getByText('Minuit rue Basse').waitFor()
  // Une réponse partielle : seule la première chaîne est connue.
  let asked = []
  await page.route('**/api/live/now*', async (route) => {
    asked.push(new URL(route.request().url()).searchParams.getAll('ch'))
    const data = await (await route.fetch()).json()
    await route.fulfill({ json: { items: data.items.slice(0, asked.length) } })
  })
  await button(page, 'Direct').click()
  check(
    'la manquante est redemandée',
    await page
      .getByText('Minuit rue Basse')
      .waitFor({ timeout: 6000 })
      .then(
        () => true,
        () => false
      )
  )
  check(
    'sans la chaîne déjà connue',
    asked[1] && !asked[1].includes('a:201'),
    JSON.stringify(asked)
  )
  await button(page, 'Accueil').click()
  asked = []
  await page.waitForTimeout(4000)
  check(
    'page quittée, ses chaînes ne sont plus demandées',
    asked.flat().every((ref) => ref === 'a:207'),
    JSON.stringify(asked)
  )
})

scenario('guide', idle, async ({ page, fixture }) => {
  await button(page, 'Direct').click()
  await button(page, 'Guide TV').click()
  check('rien n’est demandé sans recherche', gets(fixture, '/api/guide/search').length === 0)
  await button(page, 'Ce soir').click()
  check('en cours', await appears(page.getByRole('heading', { name: 'En cours' })))
  check('… et à venir', await page.getByRole('heading', { name: 'À venir' }).isVisible())
  check('la taille du guide', await appears(page.getByText(/^1\s200 programmes dans le guide\.$/)))
  check('le raccourci part au PC', gets(fixture, '/api/guide/search')[0]?.q === 'Ce soir')
  await page.getByRole('button', { name: /^Sport Douze/ }).click()
  check('sa chaîne se lance', await received(() => sentTo(fixture, '/api/play')[0]?.id === 212))
  await page.route('**/api/guide/search?*', async (route) => {
    const reply = await route.fetch()
    await route.fulfill({ response: reply, json: { ...(await reply.json()), hits: [] } })
  })
  await page.getByRole('searchbox', { name: 'Chercher un programme' }).fill('Curling')
  check('rien trouvé', await appears(page.getByText('Aucun programme pour « Curling ».')))
  check(
    '… dans un guide qui n’est pas vide',
    await appears(page.getByText(/programmes dans le guide/))
  )
})

scenario('guide vide', { fixture: { empty: true } }, async ({ page, fixture }) => {
  await button(page, 'Direct').click()
  check('sans favorite, on arrive sur « Toutes »', await appears(page.getByText(/Aucune chaîne\./)))
  await button(page, 'Guide TV').click()
  await page.getByRole('searchbox').fill('Journal')
  await button(page, 'Mettre à jour le guide').click()
  check(
    'le PC met le guide à jour',
    await received(() => sentTo(fixture, '/api/refresh')[0]?.target === 'guide')
  )
  check('et le bouton attend', await appears(button(page, 'Mise à jour en cours…')))
})

scenario('recherche, fiche puis TV', idle, async ({ page, fixture }) => {
  await openSearch(page)
  check('le champ est prêt', await field(page).evaluate((el) => el === document.activeElement))
  await page.waitForTimeout(500)
  check('rien n’est demandé à vide', gets(fixture, '/api/search').length === 0)
  await field(page).pressSequentially('marée')
  await page.getByRole('heading', { name: 'Séries' }).waitFor()
  check(
    'une seule demande après la saisie',
    gets(fixture, '/api/search').length === 1,
    JSON.stringify(gets(fixture, '/api/search'))
  )
  await card(page, /^La Marée haute/).click()
  await heading(page, 'La Marée haute').waitFor()
  await button(page, 'Retour').click()
  check('au retour, le texte est là', (await field(page).inputValue()) === 'marée')
  check('… et les résultats', await appears(card(page, /^La Marée haute/)))
  check('sans redemander', gets(fixture, '/api/search').length === 1)
  await card(page, /^La Marée haute/).click()
  await button(page, 'Reprendre à 38:05 sur la TV').click()
  check('le film part sur la TV', await received(() => sentTo(fixture, '/api/play')[0]?.id === 7))
  await button(page, 'Retour').click()
  await button(page, 'Effacer').click()
  check('la recherche est retenue', await appears(button(page, 'marée')))
  await field(page).fill('zzz')
  check('rien trouvé', await appears(page.getByText('Rien trouvé pour « zzz ».')))
  await button(page, 'Retour').click()
  await button(page, 'Films').click()
  await openSearch(page)
  check('une nouvelle recherche repart à vide', (await field(page).inputValue()) === '')
  check(
    'dans la rubrique ouverte',
    (await button(page, 'Films').getAttribute('aria-pressed')) === 'true'
  )
  await field(page).fill('Sport')
  await button(page, 'Chercher partout').click()
  check(
    'élargie à tout sans retaper',
    await appears(page.getByRole('button', { name: /^Sport Douze/ }))
  )
  await expectSoundLayout(page, 'recherche-elargie')
})

scenario('recherche, pages suivantes', idle, async ({ page, fixture }) => {
  await button(page, 'Films').click()
  await openSearch(page)
  await field(page).fill('marée')
  await button(page, 'Voir plus').click()
  check(
    'la page 2 est demandée dans les films',
    await received(() =>
      gets(fixture, '/api/search').some((q) => q.page === '2' && q.scope === 'movie')
    )
  )
  check(
    'et s’ajoute',
    await until(page, () => document.querySelectorAll('main button img').length > 30)
  )
})

scenario('recherche, résultats d’un autre type', idle, async ({ page }) => {
  await button(page, 'Films').click()
  await openSearch(page)
  await field(page).fill('Sport')
  check('il le dit', await appears(page.getByText('Rien dans les films pour « Sport ».')))
  check('… et ce qu’il y a ailleurs', await appears(page.getByText('1 résultat ailleurs.')))
  await expectSoundLayout(page, 'recherche-ailleurs')
  await button(page, 'Chercher partout').click()
  check('on élargit', await appears(page.getByRole('button', { name: /^Sport Douze/ })))
})

scenario('recherche, langue', idle, async ({ page, fixture }) => {
  const sent = () => gets(fixture, '/api/search').at(-1)
  await button(page, 'Films').click()
  await openSearch(page)
  await field(page).fill('marée')
  await button(page, 'VO').click()
  await button(page, 'ST FR').click()
  check(
    'la langue et les sous-titres partent au PC',
    await received(() => sent()?.audio === 'vo' && sent()?.subFr === '1')
  )
  await until(page, () => !document.querySelector('main')?.textContent.includes('La Marée haute'))
  await card(page, /^Contre-marée/).click()
  await button(page, 'Retour').click()
  check(
    'au retour, le filtre reste',
    (await button(page, 'VO').getAttribute('aria-pressed')) === 'true'
  )
  await button(page, 'Chaînes').click()
  check('pas de langue pour les chaînes', (await button(page, 'VO').count()) === 0)
  check('ni au PC', await received(() => sent()?.scope === 'live' && !sent()?.audio))
  await button(page, 'Films').last().click()
  await field(page).fill('Sommets')
  check(
    'rien avec ces filtres, et comment s’en défaire',
    await appears(page.getByText('Aucun titre avec ces filtres.'))
  )
  await button(page, 'Retirer les filtres').click()
  check('le titre revient', await appears(card(page, /^Trois Sommets/)))
})

scenario('recherche dans mes titres', idle, async ({ page }) => {
  await button(page, 'Mes titres').click()
  await openSearch(page)
  await field(page).fill('maree')
  check('les titres commencés', await appears(page.getByRole('heading', { name: 'En cours' })))
  check(
    'sans les répéter dans les favoris',
    // Le fichier du PC est à part, avec sa taille.
    (await page
      .locator('main')
      .getByRole('button', { name: /^La Marée haute(?!.*Go$)/ })
      .count()) === 1
  )
  await field(page).fill('Sport')
  check('les chaînes favorites', await appears(page.getByRole('heading', { name: 'Favoris' })))
  check('sans dire « rien »', (await page.getByText(/^Rien/).count()) === 0)
  await field(page).fill('hauts')
  await card(page, /^Les Hauts Plateaux S02E04/).click()
  check('une reprise ouvre sa fiche', await appears(heading(page, 'Les Hauts Plateaux')))
})

scenario('recherche, puis guide, puis recherche', idle, async ({ page }) => {
  await openSearch(page)
  await field(page).fill('Sport')
  await button(page, 'Chaînes').click()
  await button(page, 'Chercher dans le Guide TV').click()
  await page.getByRole('heading', { name: 'En cours' }).waitFor()
  await openSearch(page)
  await field(page).fill('Quatre')
  await page.getByRole('button', { name: /^Quatre Docs/ }).waitFor()
  await phoneBack(page)
  await page.getByRole('heading', { name: 'En cours' }).waitFor()
  await phoneBack(page)
  check(
    'la première recherche est retrouvée',
    await until(page, () => document.querySelector('input[type="search"]')?.value === 'Sport')
  )
  check('avec ses résultats', await appears(page.getByRole('button', { name: /^Sport Douze/ })))
})

scenario(
  'direct, défilement de « Toutes »',
  { fixture: { tvPlaying: false, extraChannels: 60 } },
  async ({ page, fixture }) => {
    await button(page, 'Direct').click()
    await button(page, 'Toutes').click()
    await page
      .getByText(/jusqu’à/)
      .first()
      .waitFor()
    await page.waitForTimeout(600)
    const first = refsAsked(fixture).flat()
    check(
      'seules les chaînes à l’écran',
      first.length > 0 && first.length < 16,
      String(first.length)
    )
    const from = refsAsked(fixture).length
    // Jusqu'en bas, la seconde page de la liste comprise.
    const last = page.getByRole('button', { name: /^(?!Autre écran).*Chaîne 79/ }).first()
    for (let i = 0; i < 10 && !(await last.isVisible()); i++) {
      await scrollDown(page)
      await page.waitForTimeout(100)
    }
    await last.waitFor()
    await scrollDown(page)
    await page.waitForTimeout(800)
    const later = refsAsked(fixture).slice(from).flat()
    check(
      'en bas, celles du bas, sans celles sautées',
      later.includes('a:359') && later.length < 45 && !later.includes('a:320'),
      later.join()
    )
  }
)

scenario(
  'guide mis à jour',
  { fixture: { tvPlaying: false, noGuide: true } },
  async ({ page, fixture }) => {
    await button(page, 'Direct').click()
    await button(page, 'Guide TV').click()
    await button(page, 'Ce soir').click()
    await button(page, 'Mettre à jour le guide').click()
    await button(page, 'Mise à jour en cours…').waitFor()
    fixture.endGuideRefresh()
    check('les programmes arrivent', await appears(page.getByRole('heading', { name: 'En cours' })))
  }
)

scenario(
  'direct, titres coupés',
  { size: SIZES[0], fixture: { tvPlaying: false, longTitles: true } },
  async ({ page }) => {
    await button(page, 'Direct').click()
    await page
      .getByText(/jusqu’à/)
      .first()
      .waitFor()
    const texts = await page.locator('main [data-ch] button').first().innerText()
    check(
      'pas de virgule détachée',
      !texts.includes(', jusqu’à') && texts.includes('jusqu’à'),
      texts
    )
    await page.setViewportSize({ width: 1400, height: 640 })
    check(
      'elle revient quand le titre tient',
      await until(page, () =>
        document.querySelector('main [data-ch]').innerText.includes(', jusqu’à')
      )
    )
  }
)

/**
 * Le navigateur d'essai n'a pas de clavier : on réduit la partie visible, et on
 * la descend dans la page comme iOS le fait.
 */
const openKeyboard = (page, { height, offsetTop = 0 }) =>
  page.evaluate(
    (visible) => {
      for (const [name, value] of Object.entries(visible)) {
        Object.defineProperty(window.visualViewport, name, { get: () => value, configurable: true })
      }
      window.visualViewport.dispatchEvent(new Event('resize'))
    },
    { height, offsetTop }
  )
/** Compte les écouteurs que la page pose sur la partie visible, à partir de maintenant. */
const countKeyboardListeners = (page) =>
  page.evaluate(() => {
    const { visualViewport: viewport } = window
    window.keyboardListeners = 0
    for (const [name, step] of [
      ['addEventListener', 1],
      ['removeEventListener', -1]
    ]) {
      const real = viewport[name].bind(viewport)
      viewport[name] = (...args) => {
        window.keyboardListeners += step
        real(...args)
      }
    }
  })
const keyboardListeners = (page) => page.evaluate(() => window.keyboardListeners)
const between = (box, top, bottom) => box.y >= top - 0.5 && box.y + box.height <= bottom + 0.5

for (const [size, height] of [
  [SIZES[0], 330],
  [PHONE, 440],
  [SIZES[3], 170]
]) {
  scenario('menu, retour, clavier ouvert', { ...idle, size }, async ({ page }) => {
    await page.getByRole('heading', { name: 'En direct' }).waitFor()
    await countKeyboardListeners(page)
    await openFeedback(page)
    const text = page.getByRole('textbox', { name: 'Ton retour' })
    const send = button(page, 'Envoyer le retour')
    await text.click()
    const offsetTop = 60
    await openKeyboard(page, { height, offsetTop })
    await page.waitForTimeout(320)
    const [panel, field] = [await sheet(page).boundingBox(), await text.boundingBox()]
    check(
      'la feuille tient au-dessus du clavier',
      between(panel, offsetTop, offsetTop + height),
      `${panel.y} à ${panel.y + panel.height}`
    )
    check(
      'le champ touché se voit',
      field.y < offsetTop + height - 40 && field.y + field.height > panel.y + 40,
      `${field.y} à ${field.y + field.height}`
    )
    await page.locator('[data-sheet-body]').evaluate((el) => (el.scrollTop = el.scrollHeight))
    const box = await send.boundingBox()
    check(
      'le bouton d’envoi aussi',
      between(box, panel.y, offsetTop + height),
      `${box.y} à ${box.y + box.height}`
    )
    await capture(page, 'retour-clavier')
    check('la page écoute le clavier', (await keyboardListeners(page)) > 0)
    await button(sheet(page), 'Fermer').click()
    await vanishes(sheet(page))
    check('fermée, elle n’écoute plus', (await keyboardListeners(page)) === 0)
  })

  scenario('télécommande, au-dessus du clavier', { size }, async ({ page }) => {
    await page.getByText('En lecture sur la TV').waitFor()
    await countKeyboardListeners(page)
    await openRemote(page)
    await button(page, 'Clavier').tap()
    const send = button(page, 'Envoyer')
    await send.waitFor()
    await openKeyboard(page, { height, offsetTop: 150 })
    await page.waitForTimeout(50)
    const box = await send.boundingBox()
    check(
      'le bouton d’envoi se voit',
      between(box, 150, 150 + height),
      `${box.y} à ${box.y + box.height}`
    )
    await capture(page, 'telecommande-clavier-ouvert')
    check('la page écoute le clavier', (await keyboardListeners(page)) > 0)
    await button(page, 'Fermer').click()
    await page.getByText('En lecture sur la TV').waitFor()
    check('quittée, la page n’écoute plus', (await keyboardListeners(page)) === 0)
  })
}

/** Remplace un fichier servi, puis rouvre la page. */
async function reopen(page, pattern, change) {
  await page.route(pattern, change)
  await page.goto(page.url())
}
const notStarted = (page) => page.getByRole('alert').filter({ hasText: 'Zapp ne démarre pas' })
const PAGE_SCRIPT = /\/phone-assets\/index-[^/]+\.js$/
const js = (body) => (route) => route.fulfill({ body, contentType: 'text/javascript' })

for (const [name, size, allowErrors, pattern, change] of [
  ['script absent', SIZES[0], /404/, PAGE_SCRIPT, (route) => route.fulfill({ status: 404 })],
  ['script coupé', PHONE, /ERR_FAILED/, PAGE_SCRIPT, (route) => route.abort()],
  ['erreur au départ', SIZES[3], /pas encore/, PAGE_SCRIPT, js('throw new Error("pas encore")')],
  ['syntaxe trop récente', PHONE, /SyntaxError/, PAGE_SCRIPT, js('let = = 1')],
  [
    'sans modules',
    PHONE,
    undefined,
    /\/$/,
    async (route) => {
      const response = await route.fetch()
      const body = (await response.text()).replace(/<script type="module"[^>]*><\/script>/, '')
      await route.fulfill({ response, body })
    }
  ]
]) {
  scenario(`ne démarre pas : ${name}`, { size, allowErrors }, async ({ page }) => {
    if (name === 'sans modules') {
      await page.addInitScript(() => delete window.HTMLScriptElement.prototype.noModule)
    }
    // La feuille de style manque aussi : le message se lit sans elle.
    await page.route(/\/phone-assets\/index-[^/]+\.css$/, (route) =>
      route.fulfill({ body: '', contentType: 'text/css' })
    )
    await reopen(page, pattern, change)
    check('la page le dit', await appears(notStarted(page)))
    check('elle dit quoi faire', await page.getByText(/au moins iOS 15.*Chrome 100/).isVisible())
    await expectSoundLayout(page)
    await capture(page, `ne-demarre-pas-${name.replaceAll(' ', '-')}`)
    await page.unrouteAll()
    if (name !== 'sans modules') {
      await button(page, 'Réessayer').click()
      await page.getByText('En lecture sur la TV').waitFor()
      check('Réessayer rouvre la page', !(await notStarted(page).isVisible()))
    }
  })
}

scenario('démarrage lent : aucun message', { allowErrors: /extension/ }, async ({ page }) => {
  await page.addInitScript(() => {
    window.seen = []
    document.addEventListener('DOMContentLoaded', () => {
      new window.MutationObserver(() => {
        if (document.querySelector('[role=alert]')) window.seen.push(document.body.innerText)
      }).observe(document.body, { childList: true, subtree: true })
    })
  })
  let release
  const held = new Promise((resolve) => (release = resolve))
  await page.route(PAGE_SCRIPT, async (route) => {
    await held
    await route.continue()
  })
  await page.goto(page.url(), { waitUntil: 'commit' })
  // Une extension du navigateur se trompe pendant ce temps.
  await page.evaluate(() =>
    window.dispatchEvent(
      new window.ErrorEvent('error', {
        message: 'extension',
        filename: 'safari-extension://x/a.js'
      })
    )
  )
  // Ou glisse dans la page un script que la page refuse.
  await page.evaluate(() => {
    const script = document.createElement('script')
    script.src = 'https://extension.invalid/a.js'
    document.head.appendChild(script)
  })
  await page.waitForTimeout(1500)
  release()
  await page.getByText('En lecture sur la TV').waitFor()
  await page.waitForTimeout(500)
  const seen = await page.evaluate(() => window.seen)
  check('le message n’est jamais passé', seen.length === 0, seen[0])
})

/** Ce que Safari 15.0 et Chrome 100 n'ont pas, retiré du navigateur d'essai et de la feuille. */
const withoutRecentCss = (css) =>
  css
    .replace(/@property [^{]+\{[^}]*\}/g, '')
    .replaceAll('@supports (color:color-mix(in lab, red, red))', '@supports (color:inconnu)')
    .replace(/@supports \(\(\(-webkit-hyphens:none\)\)[^{]*\{/, '@supports (color:red){')
    .replace(/@supports not \(height:\s*100dvh\)/, '@supports (color:red)')
    .replace(/@supports \((height:\s*100dvh|color:\s*lab\([^)]*\))\)/g, '@supports (color:inconnu)')
    .replace(/[\w-]+:[^;{}]*(\ddvh|\b(ok)?l(ab|ch)\(|color-mix)[^;{}]*(?=[;}])/g, '')
    .replace(/(overscroll-behavior|text-wrap):[^;}]*/g, '')
for (const size of [SIZES[0], PHONE, SIZES[3]]) {
  scenario('navigateur au plancher', { size }, async ({ page }) => {
    await page.addInitScript(() => {
      delete Object.hasOwn
      delete Object.groupBy
      delete window.structuredClone
      delete Array.prototype.at
      delete Array.prototype.findLast
      delete window.HTMLElement.prototype.inert
      delete window.reportError
      delete window.navigation
      delete Document.prototype.startViewTransition
    })
    let served = ''
    await reopen(page, /\/phone-assets\/index-[^/]+\.css$/, async (route) => {
      const response = await route.fetch()
      served = withoutRecentCss(await response.text())
      await route.fulfill({ response, body: served })
    })
    await page.getByText('En lecture sur la TV').waitFor()
    check('la feuille est bien réduite', served.length > 20_000 && !/@layer|dvh|lab\(/.test(served))
    const frame = await page.locator('#root > div > div').boundingBox()
    check('le cadre prend tout l’écran', frame.height === size.height, String(frame.height))
    const dock = await page.getByRole('main').boundingBox()
    check('le contenu défile dedans', dock.y + dock.height <= size.height)
    await expectSoundLayout(page)
    await capture(page, 'plancher-accueil')
    await openFeedback(page)
    await expectSoundLayout(page, 'feuille')
    await capture(page, 'plancher-feuille')
    await closeSheet(page)
    await openRemote(page)
    await expectSoundLayout(page, 'télécommande')
    await capture(page, 'plancher-telecommande')
  })
}

scenario('recherche, clavier ouvert', idle, async ({ page }) => {
  await openSearch(page)
  await field(page).fill('marée')
  await page.getByRole('heading', { name: 'Séries' }).waitFor()
  await openKeyboard(page, { height: 440 })
  const box = await field(page).boundingBox()
  check('le champ reste au-dessus du clavier', box.y + box.height <= 440, `${box.y + box.height}`)
  const main = await page.locator('main').boundingBox()
  check('les résultats aussi', main.height > 200 && main.y + main.height <= box.y)
})

for (const longTitles of [false, true]) {
  const kind = longTitles ? 'longs' : 'courts'
  for (const size of SIZES) {
    const options = { size, fixture: { longTitles, tvPlaying: false } }
    scenario(`direct et recherche, titres ${kind}`, options, async ({ page }) => {
      await button(page, 'Direct').click()
      await page
        .getByText(/jusqu’à/)
        .first()
        .waitFor()
      await shots(page, `direct-${kind}`)
      await button(page, 'Toutes').click()
      await page.getByRole('combobox', { name: 'Trier' }).waitFor()
      await page
        .getByText(/jusqu’à/)
        .first()
        .waitFor()
      await shots(page, `direct-toutes-${kind}`)
      await button(page, 'Guide TV').click()
      await shots(page, `guide-vide-${kind}`)
      await button(page, 'Ce soir').click()
      await page.getByRole('heading', { name: 'En cours' }).waitFor()
      await shots(page, `guide-${kind}`)
      await openSearch(page)
      await field(page).fill(longTitles ? 'traversée' : 'ar')
      await button(page, 'Tout').click()
      await page.getByRole('heading', { name: 'Séries' }).waitFor()
      await shots(page, `recherche-${kind}`)
    })
  }
}

// --- Télécommande. ---
const openRemote = async (page) => {
  await button(page, 'Télécommande').click()
  await heading(page, 'Télécommande').waitFor()
}
const navs = (fixture) => sentTo(fixture, '/api/nav').map((b) => `${b.action}:${b.target}`)
const orders = (fixture) => sentTo(fixture, '/api/player')
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
/** Pose la souris sur un bouton et le tient. */
async function press(page, name) {
  const box = await button(page, name).boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
}
/** Plus rien ne part vers le pavé : le compte est le même un moment après. */
async function stopped(fixture) {
  await sleep(200)
  const before = navs(fixture).length
  await sleep(500)
  return navs(fixture).length === before
}
/** La page tient entière, sans défiler. */
async function expectFits(page, label = '') {
  const [full, shown] = await page.evaluate(() => {
    const main = document.querySelector('main')
    return [main.scrollHeight, main.clientHeight]
  })
  check(`${nameOf(page)} : tout tient sans défiler${label}`, full <= shown, `${full} / ${shown} px`)
}
const tvPlayer = (over) => ({
  online: true,
  lastSeenAt: Date.now(),
  player: {
    active: true,
    state: 'playing',
    title: 'Les Hauts Plateaux',
    live: false,
    local: false,
    positionSecs: 1752,
    durationSecs: 3136,
    audioTrack: 'Français',
    subtitleTrack: null,
    payload: { type: 'episode', id: 204, seriesId: 3, sourceId: 'a' },
    ...over
  }
})

const REMOTE_STATES = {
  'TV en lecture': {},
  'PC en lecture': { tvPlaying: false, pcPlaying: true },
  'PC et TV': { pcPlaying: true },
  'TV sans lecture': { tvPlaying: false },
  'PC sans lecture': { tvOnline: false }
}
for (const longTitles of [false, true]) {
  const kind = longTitles ? 'longs' : 'courts'
  for (const size of [SIZES[0], SIZES[1], SIZES[3]]) {
    for (const [state, fixture] of Object.entries(REMOTE_STATES)) {
      const options = { size, video: 'ok', fixture: { ...fixture, longTitles } }
      scenario(`télécommande, ${state}, titres ${kind}`, options, async ({ page }) => {
        await openRemote(page)
        await button(page, 'OK').waitFor()
        await expectSoundLayout(page, `telecommande-${state.replaceAll(' ', '-')}-${kind}`)
        const cut = await heading(page, 'Télécommande').evaluate(
          (el) => el.scrollWidth - el.clientWidth
        )
        check('le titre de la page n’est pas coupé', cut <= 0, `${cut} px de trop`)
        if (size !== PHONE) return
        await expectFits(page)
        // Les encoches de la maquette : la barre d'état et celle d'accueil.
        const cdp = await page.context().newCDPSession(page)
        await cdp.send('Emulation.setSafeAreaInsetsOverride', {
          insets: { top: 47, bottom: 34 }
        })
        const top = await heading(page, 'Télécommande').boundingBox()
        check('les encoches sont prises en compte', top.y > 47, `titre à ${top.y} px`)
        await expectFits(page, ' avec les encoches')
      })
    }
  }
}

scenario('télécommande, le pavé', {}, async ({ page, fixture }) => {
  await openRemote(page)
  for (const name of ['Haut', 'Bas', 'Gauche', 'Droite', 'OK']) await button(page, name).tap()
  await button(page, 'Retour').tap()
  await button(page, 'Accueil').tap()
  await sleep(600)
  const each = ['up', 'down', 'left', 'right', 'ok', 'back', 'home'].map((a) => `${a}:samsung`)
  check('un appui, un envoi', same(navs(fixture), each), navs(fixture).join(' '))

  const count = () => navs(fixture).length
  let from = count()
  await press(page, 'Droite')
  await sleep(900)
  await page.mouse.up()
  check('une flèche tenue se répète', count() - from >= 4, `${count() - from} envois`)
  check('… et s’arrête au lâcher', await stopped(fixture))

  from = count()
  await press(page, 'OK')
  await sleep(700)
  await page.mouse.up()
  await sleep(200)
  check('OK tenu ne part qu’une fois', count() - from === 1, `${count() - from}`)

  from = count()
  await button(page, 'Bas').focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Space')
  await sleep(600)
  check('au clavier, un envoi par touche', count() - from === 2, `${count() - from}`)

  from = count()
  await button(page, 'Haut').evaluate((el) => el.click())
  await sleep(600)
  check('un lecteur d’écran (clic seul) envoie une fois', count() - from === 1, `${count() - from}`)

  const style = await button(page, 'Droite').evaluate((el) => {
    const css = getComputedStyle(el.parentElement)
    const menu = new Event('contextmenu', { bubbles: true, cancelable: true })
    el.dispatchEvent(menu)
    return {
      select: css.userSelect,
      touch: css.touchAction,
      menu: menu.defaultPrevented
    }
  })
  check(
    'ni sélection, ni zoom, ni menu d’appui long',
    style.select === 'none' && style.touch === 'none' && style.menu,
    JSON.stringify(style)
  )

  const interrupted = async (label, interrupt) => {
    await press(page, 'Droite')
    await sleep(700)
    await interrupt()
    check(`la répétition s’arrête : ${label}`, await stopped(fixture))
    await page.mouse.up()
  }
  await interrupted('geste annulé', () =>
    button(page, 'Droite').dispatchEvent('pointercancel', { pointerId: 1 })
  )
  await interrupted('page cachée', () =>
    page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
  )
  await page.evaluate(() => delete document.hidden)
  await interrupted('feuille ouverte', () =>
    page.getByRole('button', { name: /^Pilotage/ }).evaluate((el) => el.click())
  )
  await sheet(page).waitFor()
  await phoneBack(page)
  await vanishes(sheet(page))
  await interrupted('page quittée', () => phoneBack(page))
  await openRemote(page)
  await interrupted('TV éteinte', async () =>
    fixture.sse('tizen', { online: false, lastSeenAt: null, player: { active: false } })
  )
})

scenario('télécommande, réseau lent', {}, async ({ page, fixture }) => {
  let flying = 0
  let most = 0
  await page.route('**/api/nav', async (route) => {
    most = Math.max(most, ++flying)
    await sleep(800)
    flying--
    await route.continue()
  })
  await openRemote(page)
  await press(page, 'Droite')
  await sleep(2000)
  await page.mouse.up()
  await sleep(1200)
  const sent = navs(fixture).length
  check('une seule demande à la fois', most === 1, `${most} à la fois`)
  check('les répétitions ne s’empilent pas', sent >= 2 && sent <= 3, `${sent} envois en 2 s`)
  check('rien après le lâcher', await stopped(fixture))
})

scenario(
  'télécommande, pavé refusé',
  { fixture: { failing: ['/api/nav'] }, allowErrors: /500/ },
  async ({ page, fixture }) => {
    await openRemote(page)
    await press(page, 'Bas')
    await sleep(1200)
    await page.mouse.up()
    check('un échec arrête la répétition', navs(fixture).length === 1, `${navs(fixture).length}`)
    check('un seul message', (await page.locator('[data-toast]').count()) === 1)
    await capture(page, 'telecommande-refus')
  }
)

scenario('télécommande, lecture sur la TV', {}, async ({ page, fixture }) => {
  await openRemote(page)
  check('la TV n’a pas de volume', !(await page.getByRole('slider', { name: 'Volume' }).count()))
  await button(page, '−10 s').tap()
  await button(page, '+30 s').tap()
  await button(page, 'Pause').tap()
  await appears(button(page, 'Lecture'))
  await received(() => orders(fixture).length >= 3)
  check(
    'sauts et pause partent vers la TV',
    same(orders(fixture), [
      { action: 'seekDelta', target: 'samsung', value: -10 },
      { action: 'seekDelta', target: 'samsung', value: 30 },
      { action: 'toggle', target: 'samsung' }
    ]),
    JSON.stringify(orders(fixture))
  )

  fixture.sse('tizen', tvPlayer({ live: true, durationSecs: 0, title: 'Chaîne Une' }))
  check('en direct, −30 s', await appears(button(page, '−30 s')))
  check('… et pas de barre', !(await page.getByRole('slider').count()))

  await button(page, 'Plus').tap()
  await sheet(page).waitFor()
  for (const name of [/^Piste audio/, /^Sous-titres/, /^Sync son/, /^Anti-décalage/]) {
    await sheet(page).getByRole('button', { name }).tap()
  }
  await received(() => orders(fixture).length >= 7)
  check(
    'les commandes de « Plus » partent',
    same(
      orders(fixture)
        .slice(3)
        .map((o) => `${o.action}:${o.target}`),
      ['cycleAudio', 'cycleSubtitle', 'resync', 'toggleLiveSync'].map((a) => `${a}:samsung`)
    ),
    JSON.stringify(orders(fixture).slice(3))
  )
  check(
    'ni plein écran ni précédent sur la TV',
    !(await sheet(page).getByText('Plein écran').count())
  )
  await noToast(page)
  await expectSoundLayout(page, 'telecommande-plus-tv')
})

scenario('télécommande, la position', {}, async ({ page, fixture }) => {
  const name = 'Position dans la vidéo'
  await openRemote(page)
  await grab(page, name, 0.9)
  const held = await valueOf(page, name)
  fixture.sse('tizen', tvPlayer({ positionSecs: 1760 }))
  await sleep(300)
  check('tenu, le curseur ne bouge pas', (await valueOf(page, name)) === held, `${held}`)
  check('rien ne part pendant le glissement', orders(fixture).length === 0)
  await page.mouse.up()
  await received(() => orders(fixture).length >= 1)
  check(
    'un seul saut, au lâcher',
    same(orders(fixture), [{ action: 'seek', target: 'samsung', value: held }]),
    JSON.stringify(orders(fixture))
  )
  fixture.sse('tizen', tvPlayer({ positionSecs: 1761 }))
  await sleep(300)
  check('l’ancienne position ne revient pas', (await valueOf(page, name)) === held)
  fixture.sse('tizen', tvPlayer({ positionSecs: held + 1 }))
  check(
    '… puis la TV reprend la main',
    await until(page, (v) => Number(document.querySelector('.seek').value) === v, held + 1)
  )

  // Un saut juste après un glissement part de la position demandée.
  await grab(page, name, 0.5)
  const asked = await valueOf(page, name)
  await page.mouse.up()
  await button(page, '+30 s').tap()
  await sleep(300)
  check('un saut s’ajoute à la position attendue', (await valueOf(page, name)) === asked + 30)

  // Un autre titre pendant le glissement : rien ne part pour l'ancien.
  await grab(page, name, 0.2)
  const sent = orders(fixture).length
  fixture.sse('tizen', tvPlayer({ title: 'Quai 9', positionSecs: 10 }))
  await page.getByRole('heading', { name: 'Quai 9' }).waitFor()
  await page.mouse.up()
  await sleep(300)
  check(
    'un autre titre annule le glissement',
    orders(fixture).length === sent,
    JSON.stringify(orders(fixture).slice(sent))
  )
})

scenario(
  'télécommande, la position refusée ou au bout',
  { allowErrors: /400/ },
  async ({ page, fixture }) => {
    const name = 'Position dans la vidéo'
    const at = (positionSecs) => fixture.sse('tizen', tvPlayer({ positionSecs }))
    const shows = (value) =>
      until(page, (v) => Number(document.querySelector('.seek').value) === v, value)
    let refuse = () => false
    await page.route('**/api/player', async (route) => {
      const order = route.request().postDataJSON()
      const wait = refuse(order)
      if (wait === false) return route.fulfill({ json: { ok: true } })
      await sleep(wait)
      await route.fulfill({ status: 400, json: { error: 'Commande refusée.' } })
    })
    await openRemote(page)

    await grab(page, name, 0.5)
    await page.mouse.up()
    refuse = (order) => order.action === 'seekDelta' && 0
    await button(page, '+30 s').tap()
    check('un saut refusé rend la position annoncée', await shows(1752))

    let seeks = 0
    refuse = (order) => order.action === 'seek' && ++seeks === 1 && 800
    await grab(page, name, 0.9)
    await page.mouse.up()
    await grab(page, name, 0.3)
    const latest = await valueOf(page, name)
    await page.mouse.up()
    await sleep(1200)
    check(
      'un ancien saut refusé ne défait pas le suivant',
      (await valueOf(page, name)) === latest,
      `${await valueOf(page, name)} / ${latest}`
    )

    refuse = () => false
    await grab(page, name, 1)
    await page.mouse.up()
    await button(page, '+30 s').tap()
    await sleep(200)
    at(3135)
    check('au bout, on n’attend pas au-delà de la durée', await shows(3135))
  }
)

scenario(
  'télécommande, le toucher',
  { fixture: { pcPlaying: true }, allowErrors: /409/ },
  async ({ page, fixture }) => {
    await openRemote(page)
    const count = () => navs(fixture).length
    const readerClick = () => button(page, 'Haut').evaluate((el) => el.click())

    // Un navigateur qui n'envoie pas le clic après un appui.
    await page.evaluate(() =>
      window.addEventListener('click', (e) => e.stopPropagation(), { capture: true, once: true })
    )
    await button(page, 'OK').tap()
    await sleep(600)
    let from = count()
    await readerClick()
    await sleep(300)
    check('un clic de lecteur d’écran passe après un appui sans clic', count() - from === 1)

    const cdp = await page.context().newCDPSession(page)
    const finger = async (name, id) => {
      const box = await button(page, name).boundingBox()
      return { id, x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
    const first = await finger('Droite', 1)
    const second = await finger('OK', 2)
    await touch('touchStart', [first])
    await sleep(700)
    await touch('touchStart', [first, second])
    await sleep(100)
    from = count()
    await sleep(600)
    check('un second doigt arrête la répétition', count() === from, `${count() - from} de plus`)
    check(
      '… et n’envoie que sa touche',
      navs(fixture).at(-1) === 'ok:samsung',
      navs(fixture).at(-1)
    )
    await touch('touchEnd', [])
    check('au lâcher, plus rien', await stopped(fixture))
    check('… pas même un clic en retard', count() === from, `${count() - from} de plus`)
    await sleep(400)
    await readerClick()
    await sleep(300)
    check('… et le lecteur d’écran sert encore', count() - from === 1, `${count() - from}`)

    // La TV s'arrête sous le doigt : l'écran montré change.
    await press(page, 'Droite')
    await sleep(700)
    fixture.sse('tizen', tvPlayer({ active: false, state: 'idle', title: '', payload: undefined }))
    await page.getByRole('heading', { name: 'Trois Sommets' }).waitFor()
    check('un écran qui change arrête la répétition', await stopped(fixture))
    await page.mouse.up()
    await sleep(300)
    check(
      '… et rien ne part vers l’autre',
      navs(fixture).every((n) => n.endsWith(':samsung')),
      navs(fixture).join(' ')
    )
  }
)

scenario('télécommande, l’écran tenu', {}, async ({ page, fixture }) => {
  await openRemote(page)
  const swap = page.getByRole('button', { name: /^Pilotage/ }).locator('[data-swap]')
  check('un seul écran lit : pas de signe de bascule', !(await swap.count()))
  await button(page, 'Plus').tap()
  await sheet(page).waitFor()
  fixture.sse('player', { state: 'playing', title: 'Trois Sommets', durationSecs: 6720 })
  fixture.sse('tizen', tvPlayer({ active: false, state: 'idle', title: '', payload: undefined }))
  check('l’écran change : la feuille « Plus » se ferme', await vanishes(sheet(page)))
  await page.getByRole('heading', { name: 'Trois Sommets' }).waitFor()

  await button(page, 'OK').tap()
  fixture.sse('tizen', tvPlayer())
  check('deux écrans lisent : le signe de bascule', await appears(swap))
  check(
    'l’écran commandé reste montré',
    await appears(page.getByRole('heading', { name: 'Trois Sommets' }))
  )
  await expectSoundLayout(page, 'telecommande-bascule')
})

scenario('télécommande, l’écran montré ne lit rien', {}, async ({ page }) => {
  await openRemote(page)
  await button(page, 'Pilotage : TV. Choisir l’écran').tap()
  await sheet(page).getByRole('button', { name: /^PC/ }).tap()
  await page.getByRole('heading', { name: 'Rien ne joue sur le PC' }).waitFor()
  const swap = button(page, 'Pilotage : PC. Passer à la TV')
  check('l’autre lit : le signe dit où aller', await appears(swap.locator('[data-swap]')))
  await swap.tap()
  check(
    '… et un appui y va',
    await appears(page.getByRole('button', { name: 'Pilotage : TV. Choisir l’écran' }))
  )
})

scenario('télécommande, arrêter', {}, async ({ page, fixture }) => {
  await openRemote(page)
  const armed = button(page, 'Confirmer l’arrêt ?')
  await button(page, 'Arrêter').tap()
  check('un appui demande confirmation', await appears(armed))
  check('… sans rien envoyer', orders(fixture).length === 0)
  await capture(page, 'telecommande-arret')
  check(
    'elle expire',
    await button(page, 'Arrêter')
      .waitFor({ timeout: 5000 })
      .then(
        () => true,
        () => false
      )
  )
  await button(page, 'Arrêter').tap()
  fixture.sse('tizen', tvPlayer({ title: 'Quai 9' }))
  check('un autre titre l’annule', await appears(button(page, 'Arrêter')))
  await button(page, 'Arrêter').tap()
  await armed.tap()
  await received(() => orders(fixture).length >= 1)
  check(
    'le second appui arrête',
    same(orders(fixture), [{ action: 'stop', target: 'samsung' }]),
    JSON.stringify(orders(fixture))
  )
  check('sans lecture, ses commandes partent', await vanishes(button(page, 'Arrêter')))
  check('… le pavé reste', await button(page, 'OK').isEnabled())
  check('… sans « Plus »', !(await button(page, 'Plus').count()))
})

scenario(
  'télécommande, le PC',
  { fixture: { tvPlaying: false, pcPlaying: true } },
  async ({ page, fixture }) => {
    await openRemote(page)
    const sent = () => orders(fixture).map((o) => [o.action, o.value].join(' ').trim())
    await button(page, 'Baisser le volume').tap()
    await button(page, 'Monter le volume').tap()
    await button(page, 'Couper le son').tap()
    check('le muet se voit', await appears(button(page, 'Remettre le son')))
    check(
      'le volume part',
      same(sent(), ['volumeDelta -5', 'volumeDelta 5', 'mute']),
      sent().join()
    )
    await grab(page, 'Volume', 0.2)
    await sleep(200)
    const during = sent().length
    await page.mouse.up()
    const held = await valueOf(page, 'Volume')
    await sleep(300)
    check('le volume suit le doigt', during > 3, sent().slice(3).join())
    check('… et finit où on l’a lâché', sent().at(-1) === `volume ${held}`, sent().at(-1))
    check('… sans revenir', (await valueOf(page, 'Volume')) === held)

    await button(page, 'Plus').tap()
    await sheet(page).waitFor()
    const from = sent().length
    for (const name of [/^Précédent/, /^Suivant/, /^Plein écran/]) {
      await sheet(page).getByRole('button', { name }).tap()
    }
    await received(() => sent().length >= from + 3)
    check(
      'précédent, suivant, plein écran',
      same(sent().slice(from), ['previous', 'next', 'fullscreen']),
      sent().slice(from).join()
    )
    check('ni Sync son ni Anti-décalage', !(await sheet(page).getByText('Sync son').count()))
    await noToast(page)
    await expectSoundLayout(page, 'telecommande-plus-pc')
    await phoneBack(page)

    fixture.sse('player', {
      state: 'playing',
      title: 'Chaîne Une',
      positionSecs: 5,
      durationSecs: null,
      volume: 60,
      muted: false,
      source: 'stream'
    })
    check('en direct, chaîne suivante', await appears(button(page, 'Chaîne suivante')))
    check('… sans +30 s', !(await button(page, '+30 s').count()))
    await button(page, 'Chaîne précédente').tap()
    await received(() => sent().at(-1) === 'previous')
    check('elle part', sent().at(-1) === 'previous')
    check(
      'tout vers le PC',
      orders(fixture).every((o) => o.target === 'pc')
    )
  }
)

scenario('télécommande, PC et TV', { fixture: { pcPlaying: true } }, async ({ page, fixture }) => {
  await openRemote(page)
  await page.getByRole('heading', { name: 'Les Hauts Plateaux' }).waitFor()
  await button(page, 'Pilotage : TV. Passer au PC').tap()
  check('le bouton bascule', await appears(page.getByRole('heading', { name: 'Trois Sommets' })))
  await button(page, 'OK').tap()
  await button(page, 'Pause').tap()
  await received(() => orders(fixture).length && navs(fixture).length)
  check(
    'les commandes vont à l’écran montré',
    same(navs(fixture), ['ok:pc']) && orders(fixture)[0]?.target === 'pc',
    `${navs(fixture)} ${JSON.stringify(orders(fixture))}`
  )
  await phoneBack(page)
  await openRemote(page)
  check('le choix est gardé', await appears(page.getByRole('heading', { name: 'Trois Sommets' })))
  await phoneBack(page)
  await page.getByRole('button', { name: /^Les Hauts Plateaux.*sur la TV/ }).click()
  check(
    'toucher la lecture en bas montre son écran',
    await appears(button(page, 'Pilotage : TV. Passer au PC'))
  )
  await button(page, 'Pilotage : TV. Passer au PC').tap()
  fixture.sse('player', { state: 'idle', title: null, positionSecs: 0, durationSecs: null })
  check(
    'il tombe quand le PC cesse de lire',
    await appears(page.getByRole('heading', { name: 'Les Hauts Plateaux' }))
  )
  await button(page, 'Pilotage : TV. Choisir l’écran').tap()
  await sheet(page).getByRole('button', { name: /^PC/ }).tap()
  await vanishes(sheet(page))
  check(
    'seule à lire, l’autre se choisit dans la feuille',
    await appears(page.getByRole('heading', { name: 'Rien ne joue sur le PC' }))
  )
})

scenario('télécommande, clavier', {}, async ({ page, fixture }) => {
  await openRemote(page)
  await button(page, 'Clavier').tap()
  const input = page.getByRole('searchbox', { name: 'Texte à chercher sur la TV' })
  await input.waitFor()
  check('le champ a le focus', await input.evaluate((el) => el === document.activeElement))
  check(
    '16 px au moins',
    await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize) >= 16)
  )
  await input.fill('  marée  ')
  await expectSoundLayout(page, 'telecommande-clavier')
  await input.press('Enter')
  check('l’envoi se dit', await appears(page.getByText('Recherche envoyée à la TV')))
  check(
    'le texte part, sans ses espaces',
    same(sentTo(fixture, '/api/tv-search'), [{ query: 'marée', target: 'samsung' }]),
    JSON.stringify(sentTo(fixture, '/api/tv-search'))
  )
  check('le champ se referme', await vanishes(input))
})

scenario(
  'télécommande, TV hors ligne',
  { fixture: { tvOnline: false } },
  async ({ page, fixture }) => {
    await page.evaluate(() => {
      localStorage.setItem('tv2026_target', 'samsung')
      localStorage.setItem('tv2026_target_ts', String(Date.now()))
    })
    await page.reload()
    await openRemote(page)
    check(
      'la page le dit',
      await appears(page.getByText('La TV est hors ligne. Ouvre Zapp sur la TV.'))
    )
    for (const name of ['OK', 'Haut', 'Retour', 'Accueil', 'Clavier']) {
      check(`« ${name} » est inactif`, await button(page, name).isDisabled())
    }
    await expectSoundLayout(page, 'telecommande-tv-eteinte')
    check(
      'rien ne part',
      fixture.calls.every((c) => c.method === 'GET')
    )
  }
)

scenario('télécommande, continuer ici', { video: 'ok' }, async ({ page, fixture }) => {
  await openRemote(page)
  await button(page, 'Continuer ici').tap()
  await playing(page)
  check(
    'la TV s’arrête',
    same(orders(fixture)[0], { action: 'stop', target: 'samsung' }),
    JSON.stringify(orders(fixture))
  )
  await received(() => sentTo(fixture, '/api/hls/start').length)
  const started = sentTo(fixture, '/api/hls/start')[0]
  check('la lecture est ici, au même endroit', started?.startSecs === 1752, JSON.stringify(started))
})

scenario('télécommande, sans lecteur ici', { video: 'none' }, async ({ page }) => {
  await openRemote(page)
  await button(page, 'Arrêter').waitFor()
  check('« Continuer ici » n’est pas proposé', !(await button(page, 'Continuer ici').count()))
})

// --- Le menu. ---
const openMenu = async (page, row) => {
  await button(page, 'Menu').click()
  await sheet(page).getByRole('heading', { name: 'Menu' }).waitFor()
  if (row) await sheet(page).getByRole('button', { name: row }).click()
}
const openRefresh = (page) => openMenu(page, /^Mettre à jour le catalogue/)
const openFeedback = (page) => openMenu(page, /^Signaler un problème/)
const openPower = (page) => openMenu(page, /^(Éteindre ou mettre|Quitter TV2026)/)
const closeSheet = async (page) => {
  await sheet(page).getByRole('button', { name: 'Fermer', exact: true }).click()
  await vanishes(sheet(page))
}
const inSheet = (page, name) => sheet(page).getByRole('button', { name })
const message = (page) => sheet(page).getByRole('textbox', { name: 'Ton retour' })
/** La page ouverte n’affiche plus aucun message passager. */
const settled = async (page) => {
  await vanishes(page.locator('[data-toast]'))
  await page.waitForTimeout(350)
}

for (const longTitles of [false, true]) {
  const kind = longTitles ? 'longs' : 'courts'
  for (const size of SIZES) {
    scenario(`menu, titres ${kind}`, { size, fixture: { longTitles } }, async ({ page }) => {
      await page.getByRole('heading', { name: 'En direct' }).waitFor()
      await openMenu(page)
      await expectSoundLayout(page, `menu-${kind}`)
      for (const [row, shot] of [
        [/^Sources/, 'sources'],
        [/^Mettre à jour le catalogue/, 'maj'],
        [/^Signaler un problème/, 'retour'],
        [/^Éteindre ou mettre/, 'alimentation']
      ]) {
        await inSheet(page, row).click()
        await page.getByRole('button', { name: row }).waitFor({ state: 'detached' })
        await expectSoundLayout(page, `menu-${shot}-${kind}`)
        await closeSheet(page)
        await openMenu(page)
      }
    })
  }
}

scenario('menu, sources', idle, async ({ page, fixture }) => {
  await page.getByRole('heading', { name: 'En direct' }).waitFor()
  await openMenu(page)
  check(
    'la source en cours se lit dans le menu',
    await appears(inSheet(page, 'Sources Principale, et 1 secondaire'))
  )
  await inSheet(page, /^Sources/).click()
  check(
    'la principale est choisie',
    (await inSheet(page, /^Principale/).getAttribute('aria-pressed')) === 'true'
  )
  await inSheet(page, /^Secondaire/).click()
  check('choisir ferme la feuille', await vanishes(sheet(page)))
  const sources = (path, from = 0) =>
    gets(fixture, path)
      .slice(from)
      .map((q) => q.source)
  check(
    '« Pour toi » suit',
    await received(() => sources('/api/for-you').at(-1) === 'b'),
    sources('/api/for-you').join()
  )
  await button(page, 'Films').click()
  await titles(page).first().waitFor()
  check('les films aussi', sources('/api/browse').join() === 'b', sources('/api/browse').join())
  await openMenu(page, /^Sources/)
  await inSheet(page, /^Toutes les sources/).click()
  check(
    '… puis toutes les sources',
    await received(() => sources('/api/browse').at(-1) === 'mix'),
    sources('/api/browse').join()
  )
  await openMenu(page, /^Sources/)
  check(
    'la feuille montre le choix',
    (await inSheet(page, /^Toutes les sources/).getAttribute('aria-pressed')) === 'true'
  )
})

scenario('menu, une seule source', { fixture: { oneSource: true } }, async ({ page }) => {
  await page.getByRole('heading', { name: 'En direct' }).waitFor()
  await openMenu(page)
  check('pas de ligne « Sources »', !(await inSheet(page, /^Sources/).count()))
})

scenario('menu, mise à jour', idle, async ({ page, fixture }) => {
  await page.getByRole('heading', { name: 'En direct' }).waitFor()
  await openMenu(page)
  check(
    'sans heure connue, pas d’heure',
    !(await sheet(page).getByText('Dernière mise à jour').count())
  )
  await inSheet(page, /^Mettre à jour le catalogue/).click()
  await inSheet(page, 'Films').dblclick()
  check(
    'une seule demande',
    await received(() => same(sentTo(fixture, '/api/refresh'), [{ target: 'movie' }])),
    JSON.stringify(sentTo(fixture, '/api/refresh'))
  )
  check('l’avancement se dit', await appears(sheet(page).getByText('Mise à jour des films…')))
  for (const name of [/^Tout/, /^Films/, 'Séries', 'Direct', 'Guide TV']) {
    check(`« ${name} » attend`, await inSheet(page, name).isDisabled())
  }
  check('la cible en cours est dite', await appears(inSheet(page, 'Films, en cours')))
  fixture.setRefresh({ step: 'Mise à jour des séries…' })
  check('… et suit le direct', await appears(sheet(page).getByText('Mise à jour des séries…')))
  await expectSoundLayout(page, 'menu-maj-en-cours')
  fixture.setRefresh({
    running: false,
    step: null,
    summary: 'Catalogues à jour : 12 films.',
    error: 'Échec pour : séries (délai dépassé).',
    finishedAt: Date.now()
  })
  check(
    'la fin et l’échec se disent',
    (await appears(sheet(page).getByText('Catalogues à jour : 12 films.').first())) &&
      (await appears(sheet(page).getByText('Échec pour : séries (délai dépassé).').first()))
  )
  check('avec son heure', await appears(sheet(page).getByText(/^Terminée à \d\d:\d\d$/)))
  check('les boutons reviennent', await inSheet(page, 'Séries').isEnabled())
  check('en haut de page, rien à actualiser', !(await inSheet(page, 'Actualiser').count()))
  await settled(page)
  await expectSoundLayout(page, 'menu-maj-finie')
  await closeSheet(page)
  await openMenu(page)
  check(
    'le menu donne l’heure',
    await appears(sheet(page).getByText(/^Dernière mise à jour à \d\d:\d\d$/))
  )
})

scenario('menu, mise à jour en route', idle, async ({ page, fixture }) => {
  await page.getByRole('heading', { name: 'En direct' }).waitFor()
  fixture.setRefresh({ running: true, target: 'all', step: 'Mise à jour des chaînes…' })
  await page.reload()
  await openRefresh(page)
  check('ouverte en cours de route', await appears(sheet(page).getByText(/des chaînes…$/)))
  check('… les boutons attendent', await inSheet(page, 'Séries').isDisabled())
  await fixture.pause()
  fixture.setRefresh({
    running: false,
    step: null,
    summary: 'Catalogues à jour : 3 chaînes.',
    finishedAt: Date.now()
  })
  await fixture.resume()
  check(
    'au retour du PC, la feuille est à jour',
    await appears(sheet(page).getByText('Catalogues à jour : 3 chaînes.').first())
  )
  check('… et les boutons reviennent', await inSheet(page, 'Séries').isEnabled())
})
scenarios.at(-1).allowErrors = /ERR_|Failed to load/

scenario('menu, actualiser', idle, async ({ page, fixture }) => {
  await readFarDown(page, fixture)
  // Le menu est en haut de la page, hors du contenu qui défile.
  await openRefresh(page)
  const before = browsed(fixture).length
  await inSheet(page, 'Films').click()
  await sheet(page).getByText('Mise à jour des films…').waitFor()
  fixture.addMovies(3)
  fixture.setRefresh({
    running: false,
    step: null,
    summary: 'Catalogues à jour : 3 films.',
    finishedAt: Date.now()
  })
  check('la liste est relue derrière', await received(() => browsed(fixture).length > before))
  const scrolled = () => page.evaluate(() => document.querySelector('main').scrollTop)
  check('sans quitter sa place', (await scrolled()) > 200, String(await scrolled()))
  await inSheet(page, 'Actualiser').click()
  check('« Actualiser » ferme la feuille', await vanishes(sheet(page)))
  check(
    '… et montre le haut',
    await until(page, () => document.querySelector('main').scrollTop === 0)
  )
  check('… avec les nouveautés', await appears(page.getByRole('button', { name: /^Nouveauté 1/ })))
})

scenario('mise à jour finie, les pages se relisent', idle, async ({ page, fixture }) => {
  const reread = async (label, path) => {
    fixture.setRefresh({ running: true, target: 'all', step: 'Mise à jour…', finishedAt: null })
    await page.waitForTimeout(300)
    const before = gets(fixture, path).length
    fixture.setRefresh({ running: false, step: null, finishedAt: Date.now() })
    check(label, await received(() => gets(fixture, path).length > before))
  }
  await page.getByRole('heading', { name: 'En direct' }).waitFor()
  await reread('l’Accueil', '/api/resume')
  await openMine(page)
  await reread('Mes titres', '/api/resume')
  await card(page, /^Marée noire/).click()
  await heading(page, 'Marée noire').waitFor()
  await reread('la fiche', '/api/movie')
  check('… sans s’effacer', await heading(page, 'Marée noire').isVisible())
})

scenario('menu, retour', idle, async ({ page, fixture }) => {
  await page.getByRole('heading', { name: 'En direct' }).waitFor()
  await openFeedback(page)
  check(
    'on sait avant d’envoyer que ce sera publié',
    await sheet(page).getByText('sera publié dans un ticket GitHub du projet').isVisible()
  )
  await message(page).fill('abcd')
  await inSheet(page, 'Envoyer le retour').click()
  check(
    'trop court, c’est dit',
    await appears(sheet(page).getByText('Écris au moins 5 caractères.'))
  )
  check('… et rien ne part', sentTo(fixture, '/api/feedback').length === 0)
  await inSheet(page, 'Idée').click()
  await message(page).fill('Une grille du soir serait bien')
  await sheet(page)
    .getByRole('textbox', { name: /^Résumé/ })
    .fill('Grille')
  await sheet(page).getByRole('checkbox').uncheck()
  await inSheet(page, 'Envoyer le retour').dblclick()
  check(
    'envoyé une fois, sans le journal',
    await received(() =>
      same(sentTo(fixture, '/api/feedback'), [
        {
          category: 'feature',
          title: 'Grille',
          message: 'Une grille du soir serait bien',
          includeLogs: false,
          source: 'iphone-remote'
        }
      ])
    ),
    JSON.stringify(sentTo(fixture, '/api/feedback'))
  )
  check('merci', await appears(sheet(page).getByText(/Retour enregistré sur GitHub \(#12\)/)))
  check(
    'le lien du ticket',
    await appears(sheet(page).getByRole('link', { name: 'Voir le ticket' }))
  )
  check('le texte est vidé', (await message(page).inputValue()) === '')
  await expectSoundLayout(page, 'menu-retour-envoye')
})

scenario(
  'menu, retour en échec',
  { fixture: { tvPlaying: false, failing: ['/api/feedback'] }, allowErrors: /500/ },
  async ({ page }) => {
    await openFeedback(page)
    await message(page).fill('Le son est décalé')
    await inSheet(page, 'Envoyer le retour').click()
    check(
      'l’échec se dit, sans détail',
      (await appears(sheet(page).getByRole('alert'))) &&
        !(await sheet(page).getByText('Erreur interne.').count())
    )
    check('le texte reste', (await message(page).inputValue()) === 'Le son est décalé')
    await expectSoundLayout(page, 'menu-retour-echec')
    await closeSheet(page)
    await openFeedback(page)
    check('… même refermée', (await message(page).inputValue()) === 'Le son est décalé')
  }
)

scenario('menu, retour sans relai', { fixture: { noRelay: true } }, async ({ page }) => {
  await openFeedback(page)
  await message(page).fill('Le son est décalé')
  await inSheet(page, 'Envoyer le retour').click()
  const link = sheet(page).getByRole('link', { name: 'Ouvrir sur GitHub' })
  check('le lien GitHub', await appears(link))
  check(
    'sans détail interne',
    !(await sheet(page)
      .getByText(/ECONNREFUSED/)
      .count())
  )
  check('le texte reste', (await message(page).inputValue()) === 'Le son est décalé')
  await expectSoundLayout(page, 'menu-retour-lien')
})

scenario(
  'menu, alimentation',
  { fixture: { tvPlaying: false }, allowErrors: /ERR_|Failed to load/ },
  async ({ page, fixture }) => {
    const sent = () => sentTo(fixture, '/api/power')
    await openPower(page)
    await inSheet(page, /^Éteindre/).click()
    check('un premier appui n’envoie rien', sent().length === 0)
    check('… et demande confirmation', await appears(inSheet(page, /^Touche encore pour éteindre/)))
    await inSheet(page, /^Touche encore pour éteindre/).dblclick()
    await page.waitForTimeout(100)
    check('un double appui ne confirme pas', sent().length === 0, JSON.stringify(sent()))
    await expectSoundLayout(page, 'menu-alimentation-armee')
    await closeSheet(page)
    await openPower(page)
    check('quitter la feuille annule', !(await inSheet(page, /^Touche encore/).count()))
    await inSheet(page, /^Mettre en veille/).click()
    await page.waitForTimeout(4300)
    check('la confirmation expire', !(await inSheet(page, /^Touche encore/).count()))
    check(
      'quitter dit ce qu’il coupe',
      await appears(inSheet(page, /^Quitter TV2026.*La TV et ce téléphone perdront l’accès/))
    )
    await inSheet(page, /^Mettre en veille/).click()
    const hide = (hidden) =>
      page.evaluate((value) => {
        Object.defineProperty(document, 'hidden', { value, configurable: true })
        document.dispatchEvent(new Event('visibilitychange'))
      }, hidden)
    await hide(true)
    await hide(false)
    check(
      'cacher la page annule',
      await vanishes(inSheet(page, /^Touche encore/)),
      JSON.stringify(sent())
    )
    await inSheet(page, /^Éteindre/).click()
    await page.waitForTimeout(700)
    const answer = await hold(page, '**/api/power')
    await inSheet(page, /^Touche encore pour éteindre/).click()
    await closeSheet(page)
    await openPower(page)
    check('un ordre en route bloque les boutons', !(await inSheet(page, /^Éteindre/).isEnabled()))
    answer()
    check(
      'le second appui envoie',
      await received(() => same(sent(), [{ action: 'shutdown', confirm: true }])),
      JSON.stringify(sent())
    )
    check('la feuille se ferme', await vanishes(sheet(page)))
    check('la page le dit', await appears(page.getByText('Extinction du PC demandée.')))
    await fixture.pause()
    check('puis que le PC est éteint', await appears(page.getByText(/^PC éteint\./)))
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.waitForTimeout(600)
    check('sans message de panne', !(await page.locator('[data-toast]').count()))
    check('ni bandeau d’alerte', !(await page.getByText('PC injoignable.').count()))
    await settled(page)
    await expectSoundLayout(page, 'menu-pc-eteint')
    await fixture.resume()
    check('au retour du PC, tout reprend', await vanishes(page.getByText(/^PC éteint\./)))
    check('un seul ordre envoyé', sent().length === 1)
  }
)

scenario('menu, PC sans veille', { fixture: { canPowerOff: false } }, async ({ page }) => {
  await page.getByRole('heading', { name: 'En direct' }).waitFor()
  await openMenu(page)
  check('la ligne ne parle que de quitter', await appears(inSheet(page, /^Quitter TV2026/)))
  await inSheet(page, /^Quitter TV2026/).click()
  check('veille et extinction absentes', !(await inSheet(page, /veille|Éteindre/i).count()))
  check('… et c’est dit', await appears(sheet(page).getByText(/sous Windows/)))
  await expectSoundLayout(page, 'menu-sans-veille')
})

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Safari/604.1'
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 16) Chrome/141.0 Mobile Safari/537.36'
const hint = (page) => page.getByRole('complementary', { name: 'Ajouter à l’écran d’accueil' })

for (const [kind, userAgent, words, size] of [
  ['iOS', IPHONE_UA, /Partager/, SIZES[0]],
  ['Android', ANDROID_UA, /menu de Chrome/, SIZES[1]]
]) {
  scenario(`écran d’accueil, ${kind}`, { userAgent, size }, async ({ page }) => {
    check('l’astuce', await appears(hint(page)))
    check('… pour cet appareil', await appears(hint(page).getByText(words)))
    await page.getByRole('heading', { name: 'En direct' }).waitFor()
    const [box, dock] = [
      await hint(page).boundingBox(),
      await button(page, 'Télécommande').boundingBox()
    ]
    check('sans couvrir le bas', box.y + box.height <= dock.y, `${box.y + box.height} / ${dock.y}`)
    await expectSoundLayout(page, `astuce-${kind}`)
    await button(page, 'Masquer l’astuce').click()
    check('masquée', await vanishes(hint(page)))
    check(
      'le choix est retenu',
      (await page.evaluate(() => localStorage.getItem('tv2026_a2hs_dismissed'))) === '1'
    )
    await page.reload()
    await page.getByRole('heading', { name: 'En direct' }).waitFor()
    check('… après un rechargement', !(await hint(page).count()))
  })
}

scenario('écran d’accueil, déjà installée', { userAgent: IPHONE_UA }, async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(window.navigator, 'standalone', { get: () => true })
  )
  await page.reload()
  await page.getByRole('heading', { name: 'En direct' }).waitFor()
  check('pas d’astuce', !(await hint(page).count()))
})

scenario('plein écran de la page, Android', { userAgent: ANDROID_UA }, async ({ page }) => {
  await page.getByRole('heading', { name: 'En direct' }).waitFor()
  await openMenu(page)
  await expectSoundLayout(page, 'menu-android')
  await inSheet(page, /^Plein écran/).tap()
  check(
    'la page passe en plein écran',
    await until(page, () => document.fullscreenElement === document.documentElement)
  )
  check('… et la feuille se ferme', await vanishes(sheet(page)))
  await openMenu(page)
  await inSheet(page, 'Quitter le plein écran').tap()
  check('le menu en fait sortir', await until(page, () => !document.fullscreenElement))
})

scenario('plein écran de la page, iPhone', { userAgent: IPHONE_UA }, async ({ page }) => {
  await page.getByRole('heading', { name: 'En direct' }).waitFor()
  await openMenu(page)
  check('pas proposé', !(await inSheet(page, /plein écran/i).count()))
})

/** Change ce que le PC répond : `edit` reçoit les données et les modifie. */
async function edited(page, path, edit) {
  await page.unroute(path)
  await page.route(path, async (route) => {
    const reply = await route.fetch()
    const data = await reply.json()
    edit(data)
    await route.fulfill({ response: reply, json: data })
  })
}
/** Les seuls épisodes commencés ou vus de la série. */
const episodesAre = (page, over) =>
  edited(page, '**/api/series?**', (data) => {
    for (const e of data.seasons.flatMap((s) => s.episodes)) {
      Object.assign(e, { resumeSecs: 0, watched: false }, over[e.id])
    }
  })
const resumeIs = (page, over) =>
  edited(page, '**/api/resume', (data) => Object.assign(data.items[0], over))
const pressedSeason = async (page, n) =>
  (await seasonChip(page, n).getAttribute('aria-pressed')) === 'true'

scenario('reprise, l’épisode suggéré', idle, async ({ page }) => {
  await episodesAre(page, { 105: { watched: true } })
  await resumeIs(page, {
    id: 106,
    title: 'Les Hauts Plateaux S01E06',
    positionSecs: 0,
    nextUp: true
  })
  await openMine(page)
  const six = button(page, 'Regarder l’épisode 6 sur la TV')
  await card(page, /^Les Hauts Plateaux S01E06/).click()
  check('l’épisode 6, et non le premier', await appears(six))
  check(
    '… marqué dans la liste',
    (await page.locator('[aria-current="true"]').textContent()).startsWith('6')
  )
  await page.reload()
  check('rechargée, la page le garde', await appears(six))
  await button(page, 'Retour').click()
  await card(page, /^Les Hauts Plateaux S01E06/).waitFor()
  await page.goForward()
  check('retour puis suivant aussi', await appears(six))
  await seasonChip(page, 2).click()
  check('une saison touchée passe devant', (await pressedSeason(page, 2)) && (await vanishes(six)))
  await button(page, 'Retour').click()
  await page.goForward()
  await heading(page, 'Les Hauts Plateaux').waitFor()
  check('… et tient au retour sur cette page', await pressedSeason(page, 2))
  await button(page, 'Retour').click()
  await card(page, /^Les Hauts Plateaux S01E06/).click()
  check('touché de nouveau, l’épisode revient', await appears(six))
  await episodesAre(page, { 105: { watched: true }, 203: { resumeSecs: 120 } })
  await button(page, 'Retour').click()
  await page.goForward()
  check(
    'un épisode commencé depuis passe devant',
    await appears(button(page, 'Reprendre l’épisode 3 sur la TV'))
  )
})

scenario('reprise, l’épisode en cours', PLAYER, async ({ page, fixture }) => {
  const progress = { 102: { resumeSecs: 90 }, 205: { resumeSecs: 800 } }
  await episodesAre(page, progress)
  await resumeIs(page, { id: 205, title: 'Les Hauts Plateaux S02E05', positionSecs: 800 })
  await page.reload()
  const five = button(page, 'Reprendre l’épisode 5 sur la TV')
  await button(page, 'Ouvrir la fiche : Les Hauts Plateaux').click()
  check(
    'depuis l’accueil, S2E5 et non S1E2',
    (await appears(five)) && (await pressedSeason(page, 2))
  )
  await five.click()
  check('le bouton le lance', await received(() => sentTo(fixture, '/api/play')[0]?.id === 205))
  await seasonChip(page, 1).click()
  await page.reload()
  check(
    'la saison touchée tient au rechargement',
    (await appears(button(page, 'Reprendre l’épisode 2 sur la TV'))) &&
      (await pressedSeason(page, 1))
  )
  await button(page, 'Retour').click()
  await button(page, 'Ouvrir la fiche : Les Hauts Plateaux').click()
  check(
    'touché de nouveau, S2E5 et non la saison laissée',
    (await appears(five)) && (await pressedSeason(page, 2))
  )
  await seasonChip(page, 1).click()
  await page.getByRole('button', { name: /^2 Neige de juin/ }).waitFor()
  await zapp(page, 'launch', EPISODE, 'phone')
  await playing(page)
  await button(page, 'Fermer').click()
  await heading(page, 'Les Hauts Plateaux').waitFor()
  check('au retour du lecteur, la saison laissée', await pressedSeason(page, 1))
  await button(page, 'Retour').click()
  await button(page, 'Séries').click()
  await card(page, /^Les Hauts Plateaux/).click()
  await seasonChip(page, 1).click()
  await button(page, 'Retour').click()
  await button(page, 'Mes titres').click()
  await openSearch(page)
  await field(page).fill('hauts')
  await page
    .locator('main')
    .getByRole('button', { name: /^Les Hauts Plateaux S02E05/ })
    .first()
    .click()
  check('depuis la recherche aussi, malgré la saison 1 touchée avant', await appears(five))
  await episodesAre(page, { ...progress, 205: { watched: true } })
  await button(page, 'Retour').click()
  await page.goForward()
  check(
    'fini, il laisse la place au suivant',
    await appears(button(page, 'Regarder l’épisode 6 sur la TV'))
  )
})

const vlcRow = (page) => sheet(page).getByRole('button', { name: /^VLC sur ce téléphone/ })
for (const size of SIZES) {
  scenario('VLC sans passer par le lecteur', { ...PLAYER, size }, async ({ page, fixture }) => {
    const before = await page.evaluate(() => localStorage.getItem('tv2026_target'))
    /** Touche la ligne VLC, et rend ce que le PC reçoit. */
    const viaVlc = async () => {
      const count = sentTo(fixture, '/api/media-link').length
      await vlcRow(page).click()
      await sheet(page).getByRole('link', { name: 'Ouvrir dans VLC' }).waitFor()
      await button(sheet(page), 'Fermer').click()
      await vanishes(sheet(page))
      return sentTo(fixture, '/api/media-link')[count]
    }
    await button(page, 'Écran de lecture : TV').click()
    check(
      'sans titre à lancer, pas de VLC',
      (await appears(sheet(page))) && (await vlcRow(page).count()) === 0
    )
    await button(sheet(page), 'Fermer').click()

    await openMine(page)
    await card(page, /^Marée noire/).click()
    await button(page, 'Autre écran').click()
    await vlcRow(page).waitFor()
    await expectSoundLayout(page, 'ecrans-vlc')
    const film = await viaVlc()
    check(
      'un film, dans sa source',
      film?.type === 'movie' && film.id === 7 && film.sourceId === 'b',
      JSON.stringify(film)
    )
    await button(page, 'Autre écran').click()
    await sheet(page).getByRole('button', { name: /^TV/ }).click()
    await vanishes(sheet(page))
    check(
      'depuis une fiche, toucher un écran le choisit seulement',
      sentTo(fixture, '/api/play').length === 0
    )
    await button(page, 'Retour').click()

    await card(page, /^Les Hauts Plateaux/).click()
    await button(page, 'Autre écran : l’épisode 2, Neige de juin').click()
    const episode = await viaVlc()
    check(
      'un épisode de la liste',
      episode?.id === 202 && episode.seriesId === 3,
      JSON.stringify(episode)
    )
    await expectSoundLayout(page, 'serie-autre-ecran')
    await button(page, 'Retour').click()

    await button(page, 'Bibliothèque').click()
    await page.getByRole('button', { name: /^Souvenirs de juillet/ }).click()
    const file = await viaVlc()
    check('un fichier', file?.type === 'library' && file.id === 4, JSON.stringify(file))
    await card(page, /2 épisodes/).click()
    await page
      .getByRole('button', { name: /^Autre écran : / })
      .first()
      .click()
    check('un épisode de la bibliothèque', (await viaVlc())?.type === 'library')
    await expectSoundLayout(page, 'bibliotheque-serie-autre-ecran')
    await button(page, 'Retour').click()

    await button(page, 'Direct').click()
    await page
      .getByText(/jusqu’à/)
      .first()
      .waitFor()
    await expectSoundLayout(page, 'direct-autre-ecran')
    const whole = await page
      .getByText('Le grand journal')
      .first()
      .evaluate((el) => el.scrollWidth <= el.clientWidth)
    check('le programme en cours se lit en entier', whole)
    await page
      .getByRole('button', { name: /^Autre écran : / })
      .first()
      .click()
    const channel = await viaVlc()
    check(
      'une chaîne',
      channel?.type === 'live' && Boolean(channel.sourceId),
      JSON.stringify(channel)
    )

    check('le PC n’a rien converti', sentTo(fixture, '/api/hls/start').length === 0)
    check(
      'VLC n’est pas retenu comme écran',
      (await page.evaluate(() => localStorage.getItem('tv2026_target'))) !== 'phone' &&
        before !== 'phone'
    )
    check('le choix en haut n’a pas bougé', await button(page, 'Écran de lecture : TV').isVisible())
  })
}

scenario(
  'VLC refusé',
  { fixture: { tvPlaying: false, failing: ['/api/media-link'] }, allowErrors: /500/ },
  async ({ page }) => {
    await openMine(page)
    await card(page, /^Marée noire/).click()
    await button(page, 'Autre écran').click()
    await vlcRow(page).click()
    check('le refus se dit', await appears(page.getByText('Erreur interne.')))
    check('… sans feuille', await vanishes(sheet(page)))
  }
)

for (const size of SIZES) {
  scenario('affiches, épisodes sur le PC', { ...idle, size }, async ({ page }) => {
    await edited(page, '**/api/browse?**', (data) => {
      for (const i of data.items) if (i.id === 3) i.localEpisodes = 128
    })
    await edited(page, '**/api/search?**', (data) => {
      for (const i of data.series ?? []) if (i.id === 3) i.localEpisodes = 128
    })
    await button(page, 'Séries').click()
    const poster = card(page, /^Les Hauts Plateaux.*Sur le PC.*128 ép\./)
    check('leur nombre est sur l’affiche', await appears(poster))
    const cut = await poster.evaluate((el) =>
      [...el.querySelectorAll('.truncate')].some((b) => b.scrollWidth > b.clientWidth)
    )
    check('… en entier', !cut)
    await expectSoundLayout(page, 'series-episodes-pc')
    await openSearch(page)
    await field(page).fill('hauts')
    check(
      'la recherche aussi',
      await appears(
        page.getByRole('button', { name: /^Les Hauts Plateaux.*Sur le PC.*128 ép\./ }).first()
      )
    )
  })
}

for (const size of SIZES) {
  scenario('lecture en cours, le temps', { size }, async ({ page, fixture }) => {
    check('le temps écoulé', await appears(page.getByText('En lecture sur la TV, 29:12')))
    await expectSoundLayout(page, 'dock-temps')
    fixture.sse('tizen', {
      online: true,
      lastSeenAt: Date.now(),
      player: {
        active: true,
        state: 'playing',
        title: 'Ciné Sept',
        live: true,
        positionSecs: 40,
        durationSecs: 0
      }
    })
    check('pas en direct', await appears(page.getByText('En lecture sur la TV', { exact: true })))
  })
}

const BROKEN = {
  overlap: 'nav button:nth-child(2) { transform: translateX(-40px) }',
  sheet: '[role="dialog"] button + button { margin-top: -50px }',
  targets: 'nav button { min-height: 30px !important }',
  cutTargets: 'nav { height: 20px; overflow: hidden }',
  overflow: 'body { width: 120vw }',
  wideContent: 'main p { min-width: 900px }',
  wideHeader: 'nav { width: 600px }',
  wideSheet: '[role="dialog"] button { min-width: 900px }',
  hidden: 'nav { transform: translateX(60px) }',
  covered: 'header::after { content: ""; position: fixed; inset: 0; z-index: 50 }',
  toast: '[data-toast] { position: fixed; bottom: 100px; left: 60px }'
}

const TYPES = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml'
}

// --- Quand le PC répond comme le vrai : refus, lenteurs, champs absents. ---
/** Une promesse à tenir plus tard : ce que le PC attend avant de répondre. */
function later() {
  let release
  const until = new Promise((resolve) => (release = resolve))
  return { until, release: () => release() }
}
const preparing = (page) => page.getByText('Préparation de la vidéo…')

for (const [name, refusal] of [
  ['le PC sert déjà la TV', REFUSALS.tvUsesPc],
  ['la TV a la connexion', REFUSALS.tvUsesSource],
  ['la TV a la conversion', REFUSALS.tvUsesConversion],
  ['le fournisseur refuse', REFUSALS.provider],
  ['pas de ffmpeg', REFUSALS.noFfmpeg]
]) {
  scenario(
    `lecture ici refusée : ${name}`,
    { ...PLAYER, size: SIZES[0], allowErrors: /40\d|50\d/ },
    async ({ page, fixture }) => {
      const { until, release } = later()
      fixture.answer('/api/hls/start', { ...refusal, until })
      await zapp(page, 'launch', EPISODE, 'phone')
      check('la préparation se voit', await appears(preparing(page)))
      await expectSoundLayout(page, 'lecteur-prepare')
      release()
      check('le refus se dit, mot pour mot', await appears(page.getByText(refusal.error)))
      check('… une fois', (await page.getByText(refusal.error).count()) === 1)
      check('rien n’attend plus', !(await preparing(page).isVisible()))
      await expectSoundLayout(page, 'lecteur-refuse')
      check(
        'rien à arrêter : le PC n’a rien commencé',
        !posts(fixture).includes('/api/hls/stop'),
        posts(fixture).join()
      )
      await button(page, 'Réessayer').click()
      await playing(page)
      check(
        '« Réessayer » garde la position',
        sentTo(fixture, '/api/hls/start')[1].startSecs === 2280
      )
    }
  )
}

scenario(
  'quitter pendant la préparation',
  { ...PLAYER, allowErrors: /502/ },
  async ({ page, fixture }) => {
    fixture.answer('/api/hls/start', { until: later().until })
    await zapp(page, 'launch', EPISODE, 'phone')
    await preparing(page).waitFor()
    check('pas de plein écran sans vidéo', await button(page, 'Plein écran').isDisabled())
    await button(page, 'Fermer').click()
    check('la page revient', await appears(button(page, 'Menu')))
    check(
      'le PC arrête ce qu’il préparait',
      await received(() => same(sentTo(fixture, '/api/hls/stop'), [{}])),
      JSON.stringify(sentTo(fixture, '/api/hls/stop'))
    )
    await page.waitForTimeout(300)
    check('sans se plaindre', (await page.locator('[data-toast]').count()) === 0)
    await zapp(page, 'launch', FILM, 'phone')
    await playing(page)
    check('un autre titre part ensuite', sentTo(fixture, '/api/hls/start').at(-1).id === 7)
    await button(page, 'Fermer').click()
    check(
      'prête, la session s’arrête par son nom',
      await received(() => Boolean(sentTo(fixture, '/api/hls/stop')[1]?.sessionId))
    )
  }
)

scenario(
  'continuer ici, refusé',
  { video: 'ok', allowErrors: /409/ },
  async ({ page, fixture }) => {
    const { until, release } = later()
    fixture.answer('/api/hls/start', { ...REFUSALS.tvUsesSource, until })
    await openRemote(page)
    await button(page, 'Continuer ici').tap()
    check('la préparation se voit', await appears(preparing(page)))
    release()
    check('le refus se dit', await appears(page.getByText(REFUSALS.tvUsesSource.error)))
    await expectSoundLayout(page, 'continuer-ici-refuse')
    await button(page, 'Reprendre sur la TV').click()
    check(
      'la TV reprend où elle en était',
      await received(() => {
        const body = sentTo(fixture, '/api/play')[0]
        return body?.id === 204 && body.startSecs === 1752
      })
    )
  }
)

const connectionLost = (page) => page.getByText('PC injoignable. Nouvelle tentative…')
scenario(
  'trop de téléphones sur le direct',
  { fixture: { tvPlaying: false, retryMs: 2000 }, clock: true, allowErrors: /503|ERR_|Failed/ },
  async ({ page, fixture }) => {
    await page.getByRole('heading', { name: 'En direct' }).waitFor()
    await received(() => fixture.listeners() === 1)
    fixture.refuseEvents(true)
    check('le bandeau s’affiche', await appears(connectionLost(page)))
    // Le navigateur a retenté, reçu 503, et abandonné : seule la page peut le refaire.
    await page.waitForTimeout(2600)
    const asked = gets(fixture, '/api/state').length
    await page.clock.runFor(10_500)
    check('la page retente seule', await received(() => gets(fixture, '/api/state').length > asked))
    check('… sans message en plus du bandeau', (await page.locator('[data-toast]').count()) === 0)
    fixture.refuseEvents(false)
    await page.clock.runFor(10_500)
    check('une place se libère : le bandeau part', await vanishes(connectionLost(page)))
    check('… et le direct revient', fixture.listeners() === 1)
  }
)

scenario(
  'PC en veille',
  { ...idle, clock: true, allowErrors: /ERR_|Failed/ },
  async ({ page, fixture }) => {
    await page.getByRole('heading', { name: 'En direct' }).waitFor()
    await page.evaluate(() => {
      window.said = []
      new window.MutationObserver(() => {
        const toast = document.querySelector('[data-toast]')?.textContent
        if (toast) window.said.push(toast)
      }).observe(document.body, { childList: true, subtree: true, characterData: true })
    })
    await fixture.pause()
    check('le bandeau s’affiche', await appears(connectionLost(page)))
    for (let i = 0; i < 10; i++) {
      await page.clock.runFor(10_000)
      await page.waitForTimeout(50)
    }
    const said = await page.evaluate(() => window.said)
    check('rien d’autre en 100 s', said.length === 0, said[0])
    await button(page, 'Réessayer').click()
    check('« Réessayer » dit pourquoi', await until(page, () => window.said.length > 0))
    await fixture.resume()
  }
)

scenario(
  'direct muet',
  { fixture: { tvPlaying: false, retryMs: 2000 }, clock: true },
  async ({ page, fixture }) => {
    await page.getByRole('heading', { name: 'En direct' }).waitFor()
    await received(() => fixture.listeners() === 1)
    const states = () => gets(fixture, '/api/state').length
    const before = states()
    for (let i = 0; i < 4; i++) {
      await page.clock.runFor(25_000)
      fixture.sse('ping', {})
      await page.waitForTimeout(60)
    }
    check('un signe toutes les 25 s suffit', states() === before, `${states() - before} relectures`)
    await page.clock.runFor(51_000)
    check('40 s sans un signe : la page se rebranche', await received(() => states() > before))
    check('… une fois', await received(() => fixture.listeners() === 1))
  }
)

scenario(
  'du PC au téléphone',
  { fixture: { tvPlaying: false, pcPlaying: true }, video: 'ok' },
  async ({ page, fixture }) => {
    await openRemote(page)
    await button(page, 'Continuer ici').tap()
    await playing(page)
    check(
      'le PC s’arrête',
      same(orders(fixture)[0], { action: 'stop', target: 'pc' }),
      JSON.stringify(orders(fixture))
    )
    await received(() => sentTo(fixture, '/api/hls/start').length)
    const started = sentTo(fixture, '/api/hls/start')[0]
    check(
      'le titre qu’il lisait continue ici',
      started?.type === 'movie' && started.id === 8 && started.startSecs === 2285,
      JSON.stringify(started)
    )
  }
)

scenario(
  'la TV ne dit pas ce qu’elle lit',
  { ...PLAYER, fixture: { tvPayload: false } },
  async ({ page, fixture }) => {
    await zapp(page, 'continueOnPhone', 'samsung')
    check('la page le dit', await appears(page.getByText(/^Zapp ne sait pas quel titre/)))
    check('… sans arrêter la TV', orders(fixture).length === 0, JSON.stringify(orders(fixture)))
    await expectSoundLayout(page, 'tv-sans-titre')
    await openRemote(page)
    await button(page, 'Arrêter').waitFor()
    check('la télécommande ne le propose pas', !(await button(page, 'Continuer ici').count()))
  }
)

scenario(
  'un PC sans ffmpeg ni guide',
  { fixture: { hls: false, guide: false }, video: 'ok', allowErrors: /50\d/ },
  async ({ page, fixture }) => {
    await openRemote(page)
    await button(page, 'Arrêter').waitFor()
    check('« Continuer ici » n’est pas proposé', !(await button(page, 'Continuer ici').count()))
    await button(page, 'Fermer').click()
    await button(page, 'Direct').click()
    await button(page, 'Toutes').waitFor()
    check('pas d’onglet Guide', (await button(page, 'Guide TV').count()) === 0)
    await openSearch(page)
    await field(page).fill('match')
    await appears(page.getByText(/^Aucun/))
    check(
      'la recherche n’y renvoie pas',
      !(await button(page, 'Chercher dans le Guide TV').count())
    )
    await button(page, 'Retour').click()
    await openRefresh(page)
    check(
      'ni sa mise à jour',
      await sheet(page)
        .getByRole('button', { name: /^Guide/ })
        .isDisabled()
    )
    await closeSheet(page)
    await button(page, 'Écran de lecture : TV').click()
    await sheet(page).getByText('Dans VLC', { exact: true }).waitFor()
    await sheet(page)
      .getByRole('button', { name: /^Ce téléphone/ })
      .click()
    await vanishes(sheet(page))
    await button(page, 'Accueil').click()
    await button(page, 'Reprendre').click()
    check(
      'sur le téléphone, tout passe par VLC',
      await appears(sheet(page).getByRole('link', { name: 'Ouvrir dans VLC' }))
    )
    check('… sans demander de conversion', !posts(fixture).includes('/api/hls/start'))
  }
)

scenario('recherche, les fichiers du PC', idle, async ({ page, fixture }) => {
  await openSearch(page)
  const files = page.getByRole('button', { name: /[MG]o$/ })
  await field(page).fill('maree haute')
  const film = files.filter({ hasText: 'La Marée haute' })
  check('un film', await appears(film))
  await expectSoundLayout(page, 'recherche-fichiers')
  await film.click()
  check('… ouvre sa fiche de la bibliothèque', await appears(heading(page, 'La Marée haute')))
  await button(page, 'Retour').click()
  await field(page).fill('hauts plateaux')
  const episode = files.filter({ hasText: 'S02E05' })
  check('un épisode, trouvé par sa série', await appears(episode))
  check('… avec son titre', ((await episode.textContent()) ?? '').includes('Avalanche'))
  await episode.click()
  await sheet(page).getByRole('button', { name: /^TV/ }).click()
  check(
    '… part comme fichier',
    await received(() => {
      const body = sentTo(fixture, '/api/play')[0]
      return body?.type === 'library' && body.id === 3
    })
  )
})

scenario('films, triés et filtrés par le PC', idle, async ({ page }) => {
  await button(page, 'Films').click()
  await titles(page).first().waitFor()
  const shown = () => titles(page).evaluateAll((all) => all.map((el) => el.textContent))
  await page.getByRole('combobox', { name: 'Trier' }).selectOption('name:asc')
  check(
    'de A à Z',
    await until(page, () =>
      /^Contre-marée 1(?!\d)/.test(document.querySelector('main .grid button')?.textContent)
    ),
    (await shown())[0]
  )
  await page.getByRole('combobox', { name: 'Trier' }).selectOption('rating:desc')
  check(
    'le mieux noté d’abord',
    await until(page, () =>
      document.querySelector('main .grid button')?.textContent.startsWith('Trois Sommets')
    ),
    (await shown())[0]
  )
  await button(page, 'ST FR').click()
  await until(page, () =>
    document.querySelector('main .grid button')?.textContent.includes('VOSTFR')
  )
  const subtitled = await shown()
  check(
    'sous-titrés seulement',
    subtitled.length > 5 && subtitled.every((text) => text.includes('VOSTFR')),
    subtitled.find((text) => !text.includes('VOSTFR'))
  )
  await button(page, 'VF').click()
  check(
    'aucun film en français sous-titré : la page le dit',
    await appears(page.getByText('Aucun titre avec ces filtres.'))
  )
})

scenario(
  'catégories sans nombre',
  { fixture: { tvPlaying: false, counts: false } },
  async ({ page }) => {
    await button(page, 'Films').click()
    await button(page, 'Catégorie : Toutes les catégories').click()
    const row = sheet(page).getByRole('button', { name: /^Aventure/ })
    await row.waitFor()
    const text = await sheet(page).textContent()
    check(
      'ni « null » ni « 0 film »',
      !/null|NaN|undefined|\d+ films?/.test(text),
      text.slice(0, 90)
    )
    await expectSoundLayout(page, 'categories-sans-nombre')
    await row.click()
    check('elle se choisit', await appears(button(page, 'Catégorie : Aventure')))
  }
)

scenario(
  'reprises d’une source disparue',
  { fixture: { tvPlaying: false, defaultRows: true }, allowErrors: /404/ },
  async ({ page, fixture }) => {
    await page.getByRole('heading', { name: 'En direct' }).waitFor()
    check(
      'les autres chaînes disent leur programme',
      await appears(page.getByText('Minuit rue Basse, jusqu’à'))
    )
    check(
      '… sans demander la chaîne perdue',
      !refsAsked(fixture)
        .flat()
        .some((ref) => ref.startsWith('default:')),
      JSON.stringify(refsAsked(fixture))
    )
    await openMine(page)
    await card(page, /^Marée ancienne/).click()
    check(
      'la fiche dit pourquoi',
      await appears(page.getByText('Film introuvable dans le catalogue.'))
    )
    await expectSoundLayout(page, 'fiche-source-disparue')
    await button(page, 'Retour').click()
    check('… et on en revient', await appears(card(page, /^Marée ancienne/)))
  }
)

scenario(
  'source principale « default »',
  { fixture: { tvPlaying: false, masterId: 'default' } },
  async ({ page, fixture }) => {
    check('le direct dit son programme', await appears(page.getByText('Minuit rue Basse, jusqu’à')))
    check(
      'l’étoile d’une chaîne reprise est la bonne',
      await button(page, 'Retirer Ciné Sept des favoris').isVisible()
    )
    await openMine(page)
    await card(page, /^La Marée haute/).click()
    check('une reprise ouvre sa fiche', await appears(heading(page, 'La Marée haute')))
    check('… sans dire sa source', !(await page.getByText(/^Source :/).count()))
    await page.getByRole('button', { name: /^Reprendre à/ }).click()
    check(
      'elle part dans sa source',
      await received(() => sentTo(fixture, '/api/play')[0]?.sourceId === 'a')
    )
  }
)

scenario(
  'favori d’un titre disparu',
  { ...idle, allowErrors: /404/ },
  async ({ page, fixture }) => {
    await button(page, 'Direct').click()
    await button(page, 'Toutes').click()
    await button(page, 'Retirer Sport Douze des favoris').click()
    const add = button(page, 'Ajouter Sport Douze aux favoris')
    check('retirée', await appears(add))
    await noToast(page)
    fixture.dropChannel(212)
    await add.click()
    check('la remettre est refusé, et dit', await appears(page.getByText('Chaîne introuvable.')))
    check('l’étoile revient à la vérité', await appears(add))
    await expectSoundLayout(page, 'favori-refuse')
  }
)

for (const [name, refusal] of [
  ['sans dossier', REFUSALS.noFolder],
  ['sans compte', REFUSALS.noAccount]
]) {
  scenario(
    `téléchargement refusé, ${name}`,
    { ...idle, allowErrors: /400/ },
    async ({ page, fixture }) => {
      fixture.answer('/api/download', refusal)
      await card(page, /^Trois Sommets/).click()
      await button(page, 'Télécharger').click()
      check('la page dit pourquoi', await appears(page.getByText(refusal.error)))
      await expectSoundLayout(page, `telechargement-refuse-${name.replace(' ', '-')}`)
      check('le bouton reste', await button(page, 'Télécharger').isEnabled())
      await button(page, 'Télécharger').click()
      check('il se retente', await appears(page.getByText('En file', { exact: true })))
    }
  )
}

for (const [path, name, open] of [
  ['/api/movie', 'un film', (page) => card(page, /^Trois Sommets/).click()],
  ['/api/series', 'une série', (page) => card(page, /^Marée basse/).click()]
]) {
  scenario(
    `fiche en échec, ${name}`,
    { ...idle, allowErrors: /500/ },
    async ({ page, fixture }) => {
      fixture.answer(path, REFUSALS.internal)
      await open(page)
      check('la page le dit', await appears(page.getByText('Erreur interne.')))
      await expectSoundLayout(page, `fiche-echec-${name.split(' ')[1]}`)
      await button(page, 'Réessayer').click()
      check(
        '… et se relit',
        await appears(page.getByRole('button', { name: /^(Regarder|Reprendre l’épisode)/ }))
      )
    }
  )
}

/** La galerie des composants, construite comme la page mais jamais livrée. */
async function addGallery() {
  await build({
    configFile: join(ROOT, 'vite.phone.config.ts'),
    root: fileURLToPath(new URL('./phoneGallery', import.meta.url)),
    logLevel: 'error',
    build: { outDir: GALLERY, emptyOutDir: true }
  })
  const files = readdirSync(GALLERY).map((name) => [name, readFileSync(join(GALLERY, name))])
  return (extras) => {
    for (const [name, body] of files) {
      if (name === 'index.html') {
        for (const variant of ['', '-long', '-late', '-pending', '-app']) {
          extras.set(`/gallery${variant}`, { body, type: 'text/html' })
        }
      } else extras.set(`/phone-assets/${name}`, { body, type: TYPES[extname(name)] })
    }
  }
}

/** Le navigateur de Playwright, ou à défaut la version masquée la plus récente du cache. */
function browserPath() {
  if (process.env.PHONE_CHROMIUM) return process.env.PHONE_CHROMIUM
  if (existsSync(chromium.executablePath())) return undefined
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), '.cache/ms-playwright')
  const [latest] = (existsSync(cache) ? readdirSync(cache) : [])
    .filter((dir) => dir.startsWith('chromium_headless_shell-'))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
    .map((dir) => join(cache, dir, 'chrome-headless-shell-linux64/chrome-headless-shell'))
    .filter(existsSync)
  return latest
}

rmSync(SHOTS, { recursive: true, force: true })
mkdirSync(SHOTS, { recursive: true })
const started = Date.now()
const serveGallery = await addGallery()
const executablePath = browserPath()
const browser = await chromium.launch({ headless: true, executablePath })
console.log(`Navigateur ${browser.version()}${executablePath ? ` (${executablePath})` : ''}`)

try {
  for (const s of scenarios) {
    if (process.env.PHONE_ONLY && !s.name.includes(process.env.PHONE_ONLY)) continue
    current = `${s.name} (${s.size.width}×${s.size.height})`
    const from = Date.now()
    console.log(`\n${current}`)
    const fixture = await startPhoneFixture(s.fixture)
    serveGallery(fixture.extras)
    for (const [name, body] of Object.entries(BROKEN)) {
      fixture.extras.set(`/broken/${name}.css`, { body, type: 'text/css' })
    }
    const context = await browser.newContext({
      viewport: s.size,
      isMobile: true,
      hasTouch: true,
      reducedMotion: s.reducedMotion,
      userAgent: s.userAgent
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    if (s.clock) await page.clock.install()
    if (s.video)
      await page.addInitScript(fakeVideo, {
        blocked: s.video === 'blocked',
        hls: s.video !== 'none',
        mac: s.video === 'mac'
      })
    const errors = []
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    page.on('pageerror', (e) => errors.push(String(e)))
    try {
      await page.goto(fixture.url + s.path)
      await s.run({ page, fixture, context })
    } catch (e) {
      check('l’essai va au bout', false, e.message.split('\n')[0])
      await capture(page, `echec-${s.name}`).catch(() => {})
    }
    const unexpected = errors.filter((text) => !s.allowErrors?.test(text))
    check('aucune erreur de console ni de CSP', unexpected.length === 0, unexpected[0])
    await context.close()
    await fixture.close()
    console.log(`  ${((Date.now() - from) / 1000).toFixed(1)} s`)
  }
} finally {
  await browser.close()
}

console.log(`\n${((Date.now() - started) / 1000).toFixed(1)} s, captures dans ${SHOTS}`)
if (failures.length) {
  console.error(`\n${failures.length} contrôle(s) en échec :\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('Tous les contrôles passent.')
