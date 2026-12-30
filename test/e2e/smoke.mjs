/**
 * End-to-end smoke test of the BUILT app (out/), driven by Playwright, against
 * the fake provider (test/e2e/fakeProvider.mjs) and a throw-away profile: no
 * real provider, no real user data. Run with `pnpm test:e2e` (builds first).
 *
 * Linux: DISPLAY must be set explicitly, and the app's windows open there; use
 * Xvfb to keep them off your screen (see test/README.md). Exit code 1 on failure.
 * The XTREAM_* environment variables take priority over the repo's .env in dev
 * builds (see src/main/secrets/credentials.ts), so the app talks to the fake.
 */
/* global process, console, document, window, Buffer, fetch */
import { _electron as electron } from 'playwright'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync, mkdirSync, copyFileSync, writeFileSync, appendFileSync, existsSync, renameSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startFakeProvider } from './fakeProvider.mjs'

if (process.platform === 'linux' && !process.env.DISPLAY) {
  console.error(
    'DISPLAY is not set: refusing to guess a screen. Run: env -u WAYLAND_DISPLAY xvfb-run -a pnpm test:e2e'
  )
  process.exit(1)
}

const failures = []
function check(label, ok, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures.push(label)
}

const profile = mkdtempSync(join(tmpdir(), 'tv2026-e2e-'))

// A real 200 s video (tiny test pattern) so mpv can really play, seek and end.
// Needs ffmpeg + mpv; without them the real-playback checks are skipped.
const videoPath = join(profile, 'video.mp4')
const hasTool = (name) => spawnSync(name, ['-version'], { stdio: 'ignore' }).status === 0
const realPlayback =
  hasTool('ffmpeg') &&
  spawnSync('mpv', ['--version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync(
    'ffmpeg',
    ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=5', '-t', '200',
     '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', videoPath],
    { stdio: 'ignore' }
  ).status === 0
const provider = await startFakeProvider({ fail: ['series'], videos: realPlayback
    ? { 43: videoPath, 1000: videoPath, 1001: videoPath, 'archive:103': videoPath }
    : {}
})
const env = {
  ...process.env,
  XTREAM_URL: provider.url,
  XTREAM_USER: 'demo',
  XTREAM_PASS: 'demo',
  // Linux Recycle Bin inside the throw-away profile (Bibliothèque deletion).
  XDG_DATA_HOME: join(profile, 'xdg')
}
delete env.ELECTRON_RUN_AS_NODE
const launch = () =>
  electron.launch({ args: ['out/main/index.js', `--user-data-dir=${profile}`], env })

let app
try {
  // 1st launch creates the database; then seed downloads + a cached series.
  app = await launch()
  await (await app.firstWindow()).waitForTimeout(2500)
  await app.close()
  const db = new Database(join(profile, 'tv2026.db'))
  const now = Date.now()
  db.prepare(`INSERT INTO series (series_id,name,updated_at) VALUES (7,'La Série Test',?)`).run(now)
  db.prepare(`INSERT INTO series_info_cache (series_id,info_json,fetched_at) VALUES (7,?,?)`).run(
    JSON.stringify({
      seriesId: 7, name: 'La Série Test', plot: null, cast: null, director: null, genre: null,
      year: null, rating: null, cover: null, backdropUrls: [], trailer: null,
      seasons: [{ seasonNumber: 1, name: null, episodes: [
        { episodeId: 1000, title: 'Ép 1', season: 1, episodeNum: 1, containerExtension: 'mkv', durationSecs: 2600, plot: null, rating: null, image: null },
        { episodeId: 1001, title: 'Ép 2', season: 1, episodeNum: 2, containerExtension: 'mkv', durationSecs: 2600, plot: null, rating: null, image: null }
      ] }]
    }),
    now
  )
  const q = db.prepare(
    `INSERT INTO download_queue (stream_id,name,file_name,dest_path,container_extension,status,total_bytes,received_bytes,created_at,updated_at,kind)
     VALUES (?,?,?,?,'mkv',?,1000,?,?,?,?)`
  )
  q.run(42, 'FR - Le Film Test (2026)', 'film.mkv', join(profile, 'film.mkv'), 'paused', 400, now, now, 'movie')
  q.run(1000, 'La Série Test S01E01', 'ep.mkv', join(profile, 'ep.mkv'), 'completed', 1000, now, now, 'series')
  q.run(99, 'Film disparu', 'gone.mkv', join(profile, 'gone.mkv'), 'failed', 0, now, now, 'movie')
  // Un film commencé (43:12 sur 1 h 40) : à reprendre.
  db.prepare(
    `INSERT INTO watch_progress (kind,item_id,position_secs,duration_secs,watched,updated_at,name,container_extension)
     VALUES ('movie',42,2592,6000,0,?,'FR - Le Film Test (2026)','mkv')`
  ).run(now)
  db.close()

  app = await launch()
  const page = await app.firstWindow()
  await page.waitForTimeout(2500)
  const body = () => page.locator('body').innerText()
  // Visited screens stay mounted (hidden): only the visible search box counts.
  const searchField = () => page.getByPlaceholder(/rechercher/i).filter({ visible: true }).first()
  // La barre de lecture se ferme par « Arrêter », ou « Fermer » si la lecture a échoué.
  const closePlayer = page.getByRole('button', { name: /^(Arrêter|Fermer)$/ })
  const playerStatus = async () => (await page.evaluate(() => window.api.player.status())).data
  // Attendre que mpv lise vraiment (« playing » arrive avant le chargement du fichier).
  const waitPlaying = async () => {
    for (let i = 0; i < 150; i++) {
      const s = await playerStatus()
      if (s.state === 'playing' && s.positionSecs > 0.3) return
      await page.waitForTimeout(200)
    }
    throw new Error('la lecture n’a pas démarré')
  }
  const progressOf = (kind, id) => {
    const ro = new Database(join(profile, 'tv2026.db'), { readonly: true })
    try {
      return ro.prepare('SELECT * FROM watch_progress WHERE kind = ? AND item_id = ?').get(kind, id)
    } finally {
      ro.close()
    }
  }

  // « Tout mettre à jour » : séries en panne, films et chaînes quand même à jour.
  await page.getByRole('button', { name: /^Tout mettre à jour/ }).first().click()
  await page.getByRole('button', { name: 'Tout mettre à jour', exact: true }).last().click()
  await page.waitForFunction(() => /Échec pour|Catalogues à jour/.test(document.body.innerText), null, { timeout: 30_000 })
  const toast = (await body()).match(/(Mis à jour[^\n]*|Catalogues à jour[^\n]*)/)?.[0] ?? ''
  check('Tout mettre à jour continue après une panne', /3 films/.test(toast) && /séries/.test(toast) && /chaînes/.test(toast), toast)

  // Journal : une ligne par catalogue, réussite ou échec.
  await page.getByRole('button', { name: /^Réglages/ }).first().click()
  await page.getByText('Journal', { exact: true }).first().click()
  await page.waitForTimeout(800)
  const journal = await body()
  check('Journal : films mis à jour', /Catalogue des films mis à jour : 3 films/.test(journal))
  check('Journal : échec des séries', /Catalogue des séries non mis à jour/.test(journal))

  // Télécommande : tout l'écran Films au clavier seul (flèches, Entrée, Échap).
  await page.getByRole('button', { name: 'Films', exact: true }).first().click()
  await page.waitForTimeout(800)
  const focusInfo = () =>
    page.evaluate(() => {
      const a = document.activeElement
      const card = document.querySelector('.remote-card[data-remote-focus="true"]')
      return {
        label: a?.getAttribute('aria-label') ?? a?.textContent?.trim() ?? '',
        tag: a?.tagName,
        value: a?.value,
        zone: a?.closest('[data-focus-zone]')?.getAttribute('data-focus-zone') ?? null,
        card: card?.getAttribute('title') ?? null,
        input: document.documentElement.dataset.input
      }
    })
  const key = async (k, times = 1) => {
    for (let i = 0; i < times; i++) {
      await page.keyboard.press(k)
      await page.waitForTimeout(150)
    }
  }
  // ↑ until the search box: the sort and language rows sit between it and the grid.
  const upToSearch = async () => {
    for (let i = 0; i < 4 && (await focusInfo()).tag !== 'INPUT'; i++) await key('ArrowUp')
  }
  let f = await focusInfo()
  check('Clavier : au démarrage la grille des films a la sélection', f.zone === 'screen-catalog' && f.card != null, JSON.stringify(f))
  await key('Escape', 2)
  f = await focusInfo()
  check('Clavier : Retour remonte jusqu’au menu (Films)', f.zone === 'nav' && f.label === 'Films', JSON.stringify(f))
  await key('Escape')
  f = await focusInfo()
  check('Clavier : Retour dans le menu ne fait rien', f.zone === 'nav' && f.label === 'Films' && (await page.getByRole('button', { name: 'Films', exact: true }).first().isVisible()))
  await key('ArrowRight') // into the screen: back to the categories
  await key('ArrowRight') // categories → grid
  await key('ArrowRight') // second poster
  f = await focusInfo()
  const opened = f.card
  check('Clavier : → depuis les catégories va à la grille', f.zone === 'screen-catalog' && opened != null, JSON.stringify(f))
  await key('Enter')
  await page.getByRole('dialog').waitFor()
  await page.waitForTimeout(300)
  f = await focusInfo()
  check(
    'Clavier : Entrée ouvre la fiche, sélection sur Lire',
    (await page.getByRole('dialog').innerText()).includes(opened.replace(/^FR - /, '').replace(/ \(\d{4}\).*$/, '')) &&
      /^(Lire|Reprendre à)/.test(f.label),
    JSON.stringify(f)
  )
  await key('Escape')
  await page.waitForTimeout(300)
  f = await focusInfo()
  check('Clavier : Retour ferme la fiche, la sélection revient sur l’affiche', (await page.getByRole('dialog').count()) === 0 && f.card === opened, JSON.stringify(f))
  await upToSearch() // first row → search box
  await page.keyboard.type('elephant')
  await key('ArrowLeft')
  await key('Backspace')
  f = await focusInfo()
  check('Clavier : dans la recherche, ← et Retour arrière éditent le texte', f.tag === 'INPUT' && f.value === 'elephat', JSON.stringify(f))
  await page.keyboard.press('Control+a')
  await page.keyboard.type('elephant')
  await page.waitForTimeout(1200)
  await key('ArrowDown')
  f = await focusInfo()
  const shown = await page.locator('.remote-card').filter({ visible: true }).count()
  check('Clavier : ↓ quitte la recherche vers les résultats', f.card === 'L’Éléphant bleu (2024)' && shown === 1, `${JSON.stringify(f)} · ${shown} affiche(s)`)
  const caption = await page.evaluate(() => {
    const card = document.querySelector('.remote-card[data-remote-focus="true"]')
    const t = card?.querySelector('.card-title')
    return { text: t?.textContent, clamp: t && window.getComputedStyle(t).webkitLineClamp }
  })
  check('Affiches : titre sans « FR - », affiché en entier sur l’affiche sélectionnée', caption.text === 'L’Éléphant bleu (2024)' && caption.clamp === 'none', JSON.stringify(caption))
  const catLabel = await page.locator('.category-sidebar:not([inert] *) nav li').filter({ hasText: 'Films test' }).first().innerText()
  check('Catégories : préfixe « |FR| » masqué', !catLabel.includes('|FR|'), catLabel)
  await upToSearch()
  await key('Escape')
  f = await focusInfo()
  check('Clavier : Retour dans une recherche remplie la vide sans quitter le champ', f.tag === 'INPUT' && f.value === '' && f.zone === 'catalog-toolbar', JSON.stringify(f))
  // Choisir une catégorie efface la recherche ; la colonne s'élargit tant
  // qu'elle a la sélection.
  await page.keyboard.type('elephant')
  await page.waitForTimeout(1200)
  await key('Home')
  // Bord gauche du texte → vers la colonne des catégories (les puces de tri
  // sont sur le chemin, la recherche étant en haut à droite).
  for (let i = 0; i < 8 && (await focusInfo()).zone !== 'catalog-categories'; i++) await key('ArrowLeft')
  const sidebar = () =>
    page.evaluate(() => {
      const zone = document.querySelector('.category-sidebar:not([inert] *)')
      const aside = zone?.querySelector('aside')
      return { position: aside && window.getComputedStyle(aside).position, zoneW: zone?.offsetWidth, asideW: aside?.offsetWidth }
    })
  for (let i = 0; i < 6 && !/^Tous les films/.test((await focusInfo()).label ?? ''); i++) await key('ArrowDown')
  f = await focusInfo()
  let side = await sidebar()
  check('Catégories : la colonne flotte par-dessus l’écran quand elle a la sélection', f.zone === 'catalog-categories' && side.position === 'absolute' && side.asideW >= side.zoneW, `${JSON.stringify(f)} ${JSON.stringify(side)}`)
  await key('Enter')
  await page.waitForTimeout(1200)
  check('Catégories : choisir une catégorie vide la recherche', (await searchField().inputValue()) === '' && (await page.locator('.remote-card').filter({ visible: true }).count()) > 1)
  await key('ArrowRight')
  side = await sidebar()
  check('Catégories : la colonne reprend sa place en quittant', side.position === 'relative', JSON.stringify(side))
  // Tri : des puces, celle qui est active est marquée « pressée ».
  const sortChip = (name) => page.getByRole('group', { name: 'Trier par' }).filter({ visible: true }).getByRole('button', { name })
  await sortChip('Titre (A→Z)').click()
  await page.waitForTimeout(800)
  const firstTitle = await page.locator('.remote-card').filter({ visible: true }).first().getAttribute('title')
  check('Tri : la puce « Titre (A→Z) » trie et devient active', (await sortChip('Titre (A→Z)').getAttribute('aria-pressed')) === 'true' && /^Autre Film/.test(firstTitle ?? ''), firstTitle)
  await sortChip('Ajouts récents').click()
  await page.getByRole('button', { name: 'Films', exact: true }).first().click()
  await page.waitForTimeout(300)
  // « Tout mettre à jour ? » au clavier : sélection sur Annuler, Retour referme.
  await key('Escape', 2)
  for (let i = 0; i < 8 && !/^Tout mettre à jour/.test((await focusInfo()).label); i++) await key('ArrowDown')
  await key('Enter')
  await page.waitForTimeout(300)
  f = await focusInfo()
  check('Clavier : « Tout mettre à jour ? » s’ouvre sur Annuler', f.label === 'Annuler' && (await page.getByText('Tout mettre à jour ?').count()) === 1, JSON.stringify(f))
  await key('Escape')
  f = await focusInfo()
  check('Clavier : Retour referme la confirmation', (await page.getByText('Tout mettre à jour ?').count()) === 0 && /^Tout mettre à jour/.test(f.label), JSON.stringify(f))

  // Taper une lettre hors champ ouvre la recherche globale avec elle.
  await key('Escape', 2)
  await key('ArrowRight')
  await page.keyboard.type('fi')
  await page.waitForTimeout(400)
  f = await focusInfo()
  check('Clavier : taper une lettre ouvre la recherche avec elle', f.tag === 'INPUT' && f.value === 'fi' && /Rechercher partout/.test(await page.locator('input:focus').getAttribute('placeholder')), JSON.stringify(f))
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Backspace')
  await page.getByRole('button', { name: 'Films', exact: true }).first().click()
  await page.waitForTimeout(300)

  // La souris reste maître : pas d'anneau de sélection après un clic.
  await page.locator('.remote-card').filter({ visible: true }).first().click()
  await page.getByRole('dialog').waitFor()
  await page.getByRole('dialog').getByRole('button', { name: 'Fermer' }).click()
  await page.waitForTimeout(300)
  f = await focusInfo()
  check('Souris : après un clic, aucun anneau de sélection', f.input === 'pointer', JSON.stringify(f))

  // Fiche film : la taille vérifiée apparaît aussi sur l'affiche, sans recharger.
  await page.getByRole('button', { name: 'Films', exact: true }).first().click()
  await searchField().fill('Film Test')
  await page.waitForTimeout(1200)
  const poster = page.locator('button[title="Le Film Test (2026)"]').filter({ visible: true }).first()
  check('Affiche sans taille avant la fiche', !/[GM]o/.test(await poster.innerText()))
  await poster.click()
  await page.getByRole('dialog').waitFor()
  await page.waitForFunction(() => !/Vérification du fichier…/.test(document.body.innerText), null, { timeout: 15_000 })
  check('Fiche : taille du fichier', /1,8\s?Go|1,7\s?Go|1\.8\s?G/.test(await page.getByRole('dialog').innerText()))
  // Reprise de lecture : barre sur l'affiche, « Reprendre à » sur la fiche.
  const dialogText = await page.getByRole('dialog').innerText()
  check(
    'Fiche : propose de reprendre',
    /Reprendre à 43:12/.test(dialogText) && /Depuis le début/.test(dialogText)
  )
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)
  check('Affiche : barre de progression', await poster.getByRole('progressbar').isVisible())
  check('Affiche : taille sans recharger', /[GM]o/.test(await poster.innerText()), (await poster.innerText()).replace(/\n/g, ' | '))

  // « Reprendre » dans la barre latérale : la liste, puis retirer un film.
  await searchField().fill('')
  await page.getByRole('button', { name: /^▶ Reprendre/ }).click()
  await page.getByText(/Arrêté à 43:12/).waitFor({ timeout: 5000 }).catch(() => undefined)
  check('Reprendre : le film commencé est listé', /Arrêté à 43:12 · reste 56 min/.test(await body()))
  await page.getByRole('button', { name: 'Retirer' }).click()
  await page.getByText('Rien à reprendre').waitFor({ timeout: 5000 }).catch(() => undefined)
  check('Reprendre : retirer vide la liste', /Rien à reprendre/.test(await body()))
  await page.getByRole('button', { name: /^Tous les films/ }).click()

  // Lecture réelle : la position est enregistrée à l'arrêt, puis la lecture reprend là.
  if (realPlayback) {
    await searchField().fill('Autre Film')
    const other = page.locator('button[title="Autre Film (2025) CAM"]').filter({ visible: true }).first()
    await other.click()
    await page.getByRole('dialog').getByRole('button', { name: /^Lire/ }).click()
    await waitPlaying()
    await page.evaluate(() => window.api.player.seek({ positionSecs: 100 }))
    await page.waitForTimeout(2000)
    await closePlayer.click()
    await page.waitForTimeout(800)
    const saved = progressOf('movie', 43)
    check(
      'Lecture réelle : position enregistrée à l’arrêt',
      saved != null && saved.position_secs >= 100 && saved.position_secs < 110 && saved.watched === 0,
      saved ? `${saved.position_secs} s sur ${Math.round(saved.duration_secs)} s` : 'aucune ligne'
    )
    await other.click()
    await page.getByRole('dialog').getByRole('button', { name: /^Reprendre à 1:4\d/ }).click()
    await waitPlaying()
    await page.waitForTimeout(1000)
    const resumed = await playerStatus()
    check(
      'Lecture réelle : reprend où on s’était arrêté',
      resumed.positionSecs >= 95 && resumed.positionSecs < 115,
      `${Math.round(resumed.positionSecs)} s`
    )
    // Télécommande : atteindre la barre de lecture au clavier, → avance de 10 s.
    if ((await page.getByRole('dialog').count()) > 0) await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    for (let i = 0; i < 6 && (await focusInfo()).zone !== 'player-bar'; i++) await key('ArrowDown')
    const onSlider = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Position')
    for (let i = 0; i < 12 && !(await onSlider()); i++) await key('ArrowRight')
    const before = (await playerStatus()).positionSecs
    await key('ArrowRight')
    await page.waitForTimeout(1200)
    const after = (await playerStatus()).positionSecs
    check('Clavier : la barre de lecture s’atteint et → avance', (await onSlider()) && after - before >= 8, `${Math.round(before)} s → ${Math.round(after)} s`)
    // Aller presque à la fin : le film passe en « vu » et quitte « Reprendre ».
    await page.evaluate(() => window.api.player.seek({ positionSecs: 197 }))
    await page.waitForFunction(() => !/Arrêter/.test(document.body.innerText), null, { timeout: 20_000 })
    const done = progressOf('movie', 43)
    check('Lecture réelle : film terminé marqué « vu »', done != null && done.watched === 1 && done.position_secs === 0)
    await searchField().fill('')

    // Épisode suivant : bouton dans la barre, et enchaînement en fin d'épisode.
    await page.getByRole('button', { name: 'Séries', exact: true }).click()
    await page.locator('button[title="La Série Test"]').filter({ visible: true }).first().click()
    const episodes = page.getByRole('dialog')
    await episodes.getByText('Ép 1').waitFor()
    await episodes.getByRole('button', { name: 'Lire' }).first().click()
    await waitPlaying()
    const nextEp = page.getByRole('button', { name: 'Épisode suivant' })
    const prevEp = page.getByRole('button', { name: 'Épisode précédent' })
    check(
      'Épisode : « suivant » proposé, « précédent » grisé au premier',
      (await nextEp.isEnabled()) && (await prevEp.isDisabled())
    )
    await page.evaluate(() => window.api.player.seek({ positionSecs: 197 }))
    // Fin du fichier : l'épisode 2 démarre tout seul.
    let chained = null
    for (let i = 0; i < 100; i++) {
      chained = await playerStatus()
      if (/S01E02/.test(chained.title ?? '') && chained.state === 'playing' && chained.positionSecs > 0.3) break
      await page.waitForTimeout(200)
    }
    check('Épisode : le suivant s’enchaîne en fin de lecture', /S01E02/.test(chained?.title ?? ''), chained?.title ?? '')
    check('Épisode : le premier est marqué « vu »', progressOf('series', 1000)?.watched === 1)
    check('Épisode : la barre reste ouverte', await closePlayer.isVisible())
    await prevEp.click()
    for (let i = 0; i < 100; i++) {
      chained = await playerStatus()
      if (/S01E01/.test(chained.title ?? '') && chained.state === 'playing') break
      await page.waitForTimeout(200)
    }
    check('Épisode : « précédent » revient au premier', /S01E01/.test(chained?.title ?? ''), chained?.title ?? '')
    await closePlayer.click()
    await page.waitForTimeout(600)
    await page.getByRole('button', { name: 'Films', exact: true }).first().click()
  } else {
    console.log('– Lecture réelle ignorée (ffmpeg ou mpv absent)')
  }

  // Recherche tolérante : sans accents, mots dans le désordre.
  await searchField().fill('bleu elephant')
  const elephant = page.locator('button[title="L’Éléphant bleu (2024)"]').filter({ visible: true }).first()
  await elephant.waitFor({ timeout: 5000 }).catch(() => undefined)
  check('Recherche sans accents, mots dans le désordre', await elephant.isVisible())

  // Recherche globale : films, séries et chaînes d'un seul champ, puis « Tout voir ».
  await page.keyboard.press('Control+k')
  const globalField = page.getByPlaceholder(/rechercher partout/i)
  await globalField.fill('test')
  await page.getByRole('heading', { name: /^Chaînes/ }).waitFor({ timeout: 5000 }).catch(() => undefined)
  const found = await body()
  check(
    'Recherche globale : films, séries et chaînes',
    /Le Film Test/.test(found) && /La Série Test/.test(found) && /Chaîne Test HD/.test(found)
  )
  await globalField.fill('film')
  const seeAll = page.getByRole('button', { name: /^Tout voir/ })
  // 3 films « film » < 12 affichés : pas de « Tout voir » ; la requête reste en revenant.
  check('Recherche globale : pas de « Tout voir » si tout est affiché', (await seeAll.count()) === 0)
  await page.getByRole('button', { name: 'Films', exact: true }).first().click()
  await page.getByRole('button', { name: /^Recherche/ }).first().click()
  check('Recherche globale : la requête est conservée', (await globalField.inputValue()) === 'film')
  await page.getByRole('button', { name: 'Films', exact: true }).first().click()
  await page.waitForTimeout(400)

  // Téléchargements : le titre ouvre la fiche (film, série, ou message).
  await page.getByRole('button', { name: 'Téléchargements' }).first().click()
  await page.waitForTimeout(800)
  await page.getByRole('button', { name: 'Le Film Test (2026)' }).click()
  await page.getByRole('dialog').waitFor()
  check('Téléchargement → fiche du film', /Le Film Test/.test(await page.getByRole('dialog').innerText()))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: 'La Série Test S01E01' }).click()
  await page.waitForTimeout(1000)
  check('Téléchargement → fiche de la série', await page.getByRole('dialog').getByText('Saison 1').first().isVisible())
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: 'Film disparu' }).click()
  await page.waitForTimeout(600)
  check('Film disparu → message', /plus dans le catalogue/.test(await body()))

  // Direct, recherche dans les guides : la chaîne d'un programme à venir s'ouvre au clic.
  await page.getByRole('button', { name: 'Direct' }).first().click()
  await page.getByLabel('Chercher aussi dans les guides').check()
  await searchField().fill('Marathon')
  await page.getByText('Marathon solo').first().waitFor({ timeout: 20_000 })
  for (const name of ['Solo TV', 'Chaîne Test FHD']) {
    // « Chaîne Test FHD » : la variante du programme de demain (dernier bouton de ce nom).
    const target = page.getByRole('button', { name, exact: true }).last()
    const clickable = (await target.count()) > 0 && (await target.isEnabled())
    // Le titre de la barre de lecture : un <p title="nom de la chaîne">.
    const playing = page.locator(`p[title="${name}"]`)
    if (clickable) {
      await target.click()
      await playing.waitFor({ timeout: 5000 }).catch(() => undefined)
    }
    const opened = clickable && (await playing.isVisible())
    check(`Programme à venir → ouvre la chaîne « ${name} »`, opened, clickable ? '' : 'rien à cliquer')
    if (await closePlayer.isVisible()) await closePlayer.click()
    await page.waitForTimeout(600)
  }

  // Direct, liste des chaînes : cliquer sur la chaîne (logo ou nom) la lance.
  await searchField().fill('Solo')
  const row = page.locator('button[title="Regarder Solo TV"]')
  await row.first().waitFor({ timeout: 10_000 }).catch(() => undefined)
  const rowClickable = (await row.count()) > 0
  if (rowClickable) {
    await row.first().click()
    await page.locator('p[title="Solo TV"]').waitFor({ timeout: 5000 }).catch(() => undefined)
  }
  check(
    'Liste des chaînes → clic sur la chaîne la lance',
    rowClickable && (await page.locator('p[title="Solo TV"]').isVisible()),
    rowClickable ? '' : 'rien à cliquer'
  )
  if (await closePlayer.isVisible()) await closePlayer.click()
  await page.waitForTimeout(600)

  // Zapping : chaîne suivante / précédente de la catégorie, puis chaînes récentes.
  await searchField().fill('')
  await page.locator('button[title="Regarder Solo TV"]').first().click()
  await page.locator('p[title="Solo TV"]').waitFor({ timeout: 5000 }).catch(() => undefined)
  await page.getByRole('button', { name: 'Chaîne suivante' }).click()
  await page.locator('p[title="Chaîne Test HD"]').waitFor({ timeout: 5000 }).catch(() => undefined)
  check('Zapping : chaîne suivante (retour à la première)', await page.locator('p[title="Chaîne Test HD"]').isVisible())
  await page.getByRole('button', { name: 'Chaîne précédente' }).click()
  await page.locator('p[title="Solo TV"]').waitFor({ timeout: 5000 }).catch(() => undefined)
  check('Zapping : chaîne précédente', await page.locator('p[title="Solo TV"]').isVisible())
  if (await closePlayer.isVisible()) await closePlayer.click()
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: /^(🕘 )?Récentes/ }).click()
  const recentNames = await page.locator('button[title^="Regarder "]').evaluateAll((els) => els.map((e) => e.title))
  check(
    'Chaînes récentes : la dernière regardée en premier',
    recentNames[0] === 'Regarder Solo TV' && recentNames.includes('Regarder Chaîne Test HD'),
    recentNames.join(' | ')
  )

  // Rattrapage : « Revoir » dans le guide — archive servie, puis archive annoncée mais vide.
  if (realPlayback) {
    await page.getByRole('button', { name: /^Toutes les chaînes/ }).click()
    const guideOfChannel = async (name) => {
      const rowOf = page.locator('div.rounded-2xl', { has: page.locator(`button[title="Regarder ${name}"]`) })
      await rowOf.getByRole('button', { name: 'Guide', exact: true }).click()
      await page
        .getByRole('dialog')
        .getByText('Émission passée')
        .waitFor({ timeout: 10_000 })
        .catch(async () => {
          if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT })
          const shown = (await page.getByRole('dialog').count()) ? await page.getByRole('dialog').innerText() : '(aucun dialogue)'
          throw new Error(`guide de ${name} sans « Émission passée » : ${shown.replace(/\s+/g, ' ').slice(0, 200)}`)
        })
    }
    await guideOfChannel('Solo TV')
    await page.getByRole('dialog').getByRole('button', { name: 'Revoir' }).click()
    await waitPlaying()
    const replay = await playerStatus()
    check(
      'Rattrapage : le programme passé est relu',
      /Émission passée — Solo TV/.test(replay.title ?? '') && replay.durationSecs > 100,
      `${replay.title} (${Math.round(replay.durationSecs ?? 0)} s)`
    )
    check('Rattrapage : pas de zapping sur un programme relu', (await page.getByRole('button', { name: 'Chaîne suivante' }).count()) === 0)
    await closePlayer.click()
    await page.waitForTimeout(600)
    await guideOfChannel('Chaîne Test HD')
    await page.getByRole('dialog').getByRole('button', { name: 'Revoir' }).click()
    await page.getByText(/Rattrapage indisponible/).first().waitFor({ timeout: 20_000 }).catch(() => undefined)
    check('Rattrapage : archive vide → message clair', /Rattrapage indisponible/.test(await body()))
    if (await closePlayer.isVisible()) await closePlayer.click()
    await page.waitForTimeout(600)
  }

  // Bibliothèque : Actualiser retrouve les fichiers ajoutés à la main ; lecture
  // locale ; suppression avec double confirmation ; dossier débranché.
  const dl = join(profile, 'dl')
  mkdirSync(join(dl, 'Films'), { recursive: true })
  const autre = join(dl, 'Films', 'FR - Autre Film (2025) CAM.mp4')
  const inconnu = join(dl, 'Films', 'Inconnu total.mkv')
  // The test video is tiny: pad it past the 1 MB minimum (mpv ignores the tail).
  if (realPlayback) copyFileSync(videoPath, autre)
  appendFileSync(autre, Buffer.alloc(2_000_000))
  writeFileSync(inconnu, Buffer.alloc(2_000_000))
  // Le dossier doit venir du sélecteur système : on le simule, puis on l'enregistre.
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, dl)
  await page.evaluate(async (dir) => {
    await window.api.settings.pickDownloadDir()
    await window.api.settings.set({ downloadDir: dir })
  }, dl)
  await page.getByRole('button', { name: /^Bibliothèque/ }).first().click()
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Actualiser' }).click()
  await page.waitForFunction(() => /ajoutés?, \d+ retiré/.test(document.body.innerText), null, { timeout: 15_000 })
  let libText = await body()
  check('Bibliothèque : Actualiser trouve les 2 fichiers ajoutés à la main', /2 ajoutés, 0 retiré/.test(libText), libText.slice(0, 300))
  check('Bibliothèque : le film reconnu malgré « CAM », rangé dans Films', /Films\s*1/.test(libText) && /Autre Film \(2025\) CAM/.test(libText), libText.replace(/\n+/g, ' | ').slice(0, 400))
  check('Bibliothèque : le fichier inconnu va dans « Autres fichiers »', /Autres fichiers\s*1/.test(libText))
  // Un clic sur un film ouvre sa fiche, il ne le lance pas.
  await page.locator('.remote-card').filter({ visible: true }).first().click()
  await page.waitForTimeout(1000)
  const sheet = page.getByRole('dialog')
  check(
    'Bibliothèque : un clic sur un film ouvre sa fiche (pas la lecture)',
    (await sheet.count()) > 0 && /Autre Film/.test(await sheet.first().innerText()) && !['loading', 'playing'].includes((await playerStatus()).state),
    `dialogues ${await sheet.count()}, lecteur ${(await playerStatus()).state}`
  )
  check(
    'Bibliothèque : la fiche d’un film déjà sur le disque ne propose pas « Télécharger »',
    (await sheet.count()) > 0 && (await sheet.getByRole('button', { name: /^Télécharger/ }).count()) === 0 && /hors-ligne/.test(await sheet.first().innerText())
  )
  if (realPlayback && (await sheet.count()) > 0) {
    // Fichier trouvé par « Actualiser » (pas un téléchargement) : la fiche lit quand même le local.
    await sheet.getByRole('button', { name: /^Lire/ }).first().click()
    await waitPlaying()
    check('Bibliothèque : « Lire » dans la fiche lit le fichier local', (await playerStatus()).source === 'local')
    await closePlayer.click()
    await page.waitForTimeout(800)
  } else if ((await sheet.count()) > 0) {
    await page.keyboard.press('Escape')
    await page.waitForTimeout(400)
  }
  // Souris : un double-clic sur « Supprimer » ne doit pas valider la 2e confirmation.
  await page.getByRole('button', { name: 'Supprimer', exact: true }).last().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Supprimer', exact: true }).dblclick()
  await page.waitForTimeout(800)
  check('Bibliothèque : un double-clic sur « Supprimer » ne supprime rien', existsSync(autre), `fichier ${existsSync(autre) ? 'présent' : 'supprimé'}`)
  if ((await page.getByRole('dialog').count()) > 0) await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  // Suppression au clavier dans « Autres fichiers ».
  await page.getByRole('button', { name: /^Autres fichiers/ }).click()
  await page.waitForTimeout(300)
  // onglets → langue → grille → barre d'actions
  for (let i = 0; i < 5 && !/^(Lire|Supprimer)$/.test((await focusInfo()).label); i++) await key('ArrowDown')
  for (let i = 0; i < 4 && (await focusInfo()).label !== 'Supprimer'; i++) await key('ArrowRight')
  await key('Enter')
  let fi = await focusInfo()
  check('Bibliothèque : 1re confirmation ouverte sur « Annuler »', fi.label === 'Annuler' && fi.zone === 'library-delete', JSON.stringify(fi))
  await key('ArrowRight')
  await key('Enter')
  fi = await focusInfo()
  check('Bibliothèque : 2e confirmation ouverte sur « Annuler »', fi.label === 'Annuler' && /Vraiment/.test(await body()), JSON.stringify(fi))
  await key('Enter') // un OK de trop : annule
  await page.waitForTimeout(400)
  check('Bibliothèque : un OK distrait ne supprime rien', existsSync(inconnu) && (await page.getByRole('dialog').count()) === 0)
  for (let i = 0; i < 4 && (await focusInfo()).label !== 'Supprimer'; i++) await key('ArrowRight')
  await key('Enter')
  await key('ArrowRight') // étape 1 : Annuler → Supprimer
  await key('Enter')
  await page.waitForTimeout(700) // l'étape 2 ignore les appuis juste après son ouverture
  await key('ArrowLeft') // étape 2 : « Oui, supprimer » est à gauche d'Annuler
  await key('Enter')
  await page.waitForTimeout(1200)
  libText = await body()
  check('Bibliothèque : « Oui, supprimer » met le fichier à la Corbeille', !existsSync(inconnu) && !/Autres fichiers/.test(libText), libText.match(/(mis à la Corbeille|Impossible[^\n]*)/)?.[0] ?? '')
  // Dossier débranché : rien n'est retiré.
  renameSync(dl, `${dl}-off`)
  await page.getByRole('button', { name: 'Films', exact: true }).first().click()
  await page.getByRole('button', { name: /^Bibliothèque/ }).first().click()
  await page.waitForTimeout(800)
  libText = await body()
  check('Bibliothèque : dossier introuvable → bandeau, entrées gardées', /introuvable/.test(libText) && /Autre Film \(2025\) CAM/.test(libText))
  renameSync(`${dl}-off`, dl)
  await page.getByRole('button', { name: 'Films', exact: true }).first().click()
  await page.waitForTimeout(300)

  // Nouveautés : 3 versions, les autres repliées.
  await page.getByRole('button', { name: /^Réglages/ }).first().click()
  await page.getByText('Application', { exact: true }).first().click()
  await page.waitForTimeout(600)
  const news = await body()
  check('Nouveautés : versions précédentes repliées', /Afficher les versions précédentes \(\d+\)/.test(news))

  // Télécommande sur téléphone : activation, QR code, auth obligatoire, recherche catalogue, révocation.
  await page.getByText('Télécommande', { exact: true }).first().click()
  await page.waitForTimeout(400)
  const remoteToggle = page.getByLabel('Activer le serveur télécommande sur le réseau local')
  await remoteToggle.check()
  await page.waitForFunction(() => /Serveur actif/.test(document.body.innerText), null, { timeout: 10_000 })
  const remoteStatus = (await page.evaluate(() => window.api.remoteServer.status())).data
  check(
    'Télécommande téléphone : serveur actif avec QR code SVG',
    remoteStatus.running && typeof remoteStatus.pairUrl === 'string' && remoteStatus.qrSvg?.startsWith('<svg '),
    remoteStatus.baseUrl ?? remoteStatus.error ?? ''
  )
  if (remoteStatus.running && remoteStatus.pairUrl) {
    const localBase = `http://127.0.0.1:${remoteStatus.port}`
    const localPair = remoteStatus.pairUrl.replace(remoteStatus.baseUrl, localBase)
    const unauth = await fetch(`${localBase}/api/state`)
    check('Télécommande téléphone : 401 sans appairage QR', unauth.status === 401, `HTTP ${unauth.status}`)
    const pair = await fetch(localPair, { redirect: 'manual' })
    const cookie = (pair.headers.get('set-cookie') ?? '').split(';')[0]
    check('Télécommande téléphone : /pair délivre le cookie et redirige', pair.status === 302 && cookie.startsWith('tv2026_remote='))
    const home = await fetch(`${localBase}/`, { headers: { Cookie: cookie } })
    const script = /<script[^>]* src="(\/phone-assets\/[^"]+\.js)"/.exec(await home.text())?.[1]
    check('Télécommande téléphone : / sert la page Zapp', home.status === 200 && Boolean(script), `HTTP ${home.status}`)
    const asset = script ? await fetch(`${localBase}${script}`) : null
    check(
      'Télécommande téléphone : son script est servi par l’app construite',
      asset?.status === 200 && /javascript/.test(asset.headers.get('content-type') ?? ''),
      asset ? `HTTP ${asset.status}` : 'aucun script'
    )
    const former = await fetch(`${localBase}/zapp`, { redirect: 'manual' })
    check('Télécommande téléphone : /zapp renvoie à /', former.status === 302 && former.headers.get('location') === '/')
    const srch = await (await fetch(`${localBase}/api/search?q=elephant`, { headers: { Cookie: cookie } })).json()
    check('Télécommande téléphone : recherche catalogue réelle', srch.movies?.some((m) => /Éléphant bleu/.test(m.title)))
    await fetch(`${localBase}/api/tv-search`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'elephant' })
    })
    await page.waitForTimeout(400)
    const tvSearchInput = page.getByPlaceholder(/rechercher partout/i)
    check(
      'Télécommande téléphone : recherche envoyée ouvre la Recherche TV',
      (await tvSearchInput.isVisible()) && (await tvSearchInput.inputValue()) === 'elephant'
    )
    await page.getByRole('button', { name: /^Réglages/ }).first().click()
    await page.getByText('Télécommande', { exact: true }).first().click()
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: 'Régénérer le QR code' }).click()
    await page.waitForTimeout(400)
    const afterRegen = await fetch(`${localBase}/api/state`, { headers: { Cookie: cookie } })
    check('Télécommande téléphone : régénérer le QR code révoque les appareils', afterRegen.status === 401, `HTTP ${afterRegen.status}`)
    await page.getByLabel('Activer le serveur télécommande sur le réseau local').uncheck()
    await page.waitForTimeout(400)
  }

  // Mode TV : lancement avec --tv (raccourci du mini PC).
  await app.close()
  app = await electron.launch({
    args: ['out/main/index.js', `--user-data-dir=${profile}`, '--tv'],
    env
  })
  const tv = await app.firstWindow()
  await tv.waitForTimeout(2500)
  const tvState = () =>
    tv.evaluate(() => ({
      tv: document.documentElement.classList.contains('tv'),
      input: document.documentElement.dataset.input,
      selected: document.querySelectorAll('[data-remote-focus="true"]').length
    }))
  const fullScreen = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isFullScreen())
  let st = await tvState()
  check('Mode TV : --tv met l’interface en mode TV et en plein écran', st.tv && fullScreen === true, JSON.stringify({ ...st, fullScreen }))
  await tv.mouse.move(200, 200)
  await tv.mouse.move(400, 300)
  await tv.waitForTimeout(200)
  st = await tvState()
  check('Mode TV : la sélection reste visible quand la souris bouge', st.input === 'keys' && st.selected > 0, JSON.stringify(st))
  // Menu « Éteindre » : chaque action demande confirmation, Annuler sélectionné.
  const tvLabel = () =>
    tv.evaluate(() => (document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '').trim())
  const tvKey = async (k) => {
    await tv.keyboard.press(k)
    await tv.waitForTimeout(200)
  }
  await tvKey('Escape')
  await tvKey('Escape')
  for (let i = 0; i < 16 && (await tvLabel()) !== 'Éteindre'; i++) await tvKey('ArrowDown')
  await tvKey('Enter')
  const menuLabel = await tvLabel()
  await tvKey('Enter')
  const confirmLabel = await tvLabel()
  check('Mode TV : Éteindre → Quitter demande confirmation, Annuler sélectionné', menuLabel === 'Quitter Zapp' && confirmLabel === 'Annuler', `${menuLabel} → ${confirmLabel}`)
  await tvKey('Escape')
  await tvKey('Escape')
  check('Mode TV : Retour referme le menu Éteindre', (await tv.getByText('Quitter Zapp').count()) === 0 && (await tvLabel()) === 'Éteindre')
} catch (e) {
  check(
    'scénario terminé sans exception',
    false,
    e instanceof Error ? e.message.split('\n').slice(0, 3).join(' ').replace(/\s+/g, ' ') : String(e)
  )
} finally {
  await app?.close().catch(() => undefined)
  provider.close()
  rmSync(profile, { recursive: true, force: true })
}

console.log(failures.length ? `\n${failures.length} échec(s)` : '\nTout est vert')
process.exit(failures.length ? 1 : 0)
