/*
 * Dit que la page ne démarre pas, au lieu de la laisser vide : navigateur trop
 * ancien, script absent, erreur avant le premier affichage. Servi tel quel, avant
 * la page : un vieux navigateur doit pouvoir le lire, donc ES5 seulement.
 */
;(function () {
  var message = null
  var failed = false

  function root() {
    return document.getElementById('root')
  }

  function hide() {
    if (message && message.parentNode) message.parentNode.removeChild(message)
    message = null
  }

  function line(tag, text) {
    var el = document.createElement(tag)
    el.appendChild(document.createTextNode(text))
    el.style.margin = '0 0 16px'
    message.appendChild(el)
    return el
  }

  function show() {
    if (message || !root() || root().firstChild) return
    message = document.createElement('div')
    message.setAttribute('role', 'alert')
    // La feuille de style manque peut-être aussi.
    message.style.cssText =
      'position:absolute;top:0;left:0;right:0;min-height:100%;box-sizing:border-box;' +
      'padding:72px 24px 24px;background:#100d18;color:#f5f2fb;font:16px/1.5 system-ui,sans-serif'
    var title = line('h1', 'Zapp ne démarre pas')
    title.style.fontSize = '24px'
    title.style.lineHeight = '1.25'
    line('p', 'Vérifie le Wi-Fi et que Zapp est ouvert sur le PC, puis réessaie.')
    line(
      'p',
      'Si ça continue, mets ton téléphone à jour : il faut au moins iOS 15 sur iPhone, ou Chrome 100 sur Android.'
    )
    var retry = line('button', 'Réessayer')
    retry.type = 'button'
    retry.style.cssText =
      'min-height:48px;padding:0 24px;border:0;border-radius:14px;' +
      'background:#ff7a59;color:#100d18;font:bold 16px system-ui,sans-serif'
    retry.onclick = function () {
      window.location.reload()
    }
    document.body.appendChild(message)
  }

  /** Après un court délai : une erreur n'empêche pas toujours la page de s'afficher. */
  function fail() {
    if (failed) return
    failed = true
    setTimeout(function () {
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show)
      else show()
    }, 300)
  }

  function onError(event) {
    var target = event.target
    // Une extension du navigateur se trompe aussi : seuls les fichiers de la page comptent.
    if (target && target !== window) {
      if (target.tagName === 'SCRIPT' && target.src.indexOf('/phone-assets/') >= 0) fail()
      return
    }
    if (event.filename ? event.filename.indexOf('/phone-assets/') >= 0 : event.error) fail()
  }

  window.addEventListener('error', onError, true)
  if (!('noModule' in document.createElement('script'))) fail()

  document.addEventListener('DOMContentLoaded', function () {
    if (!root() || !window.MutationObserver) return
    var observer = new MutationObserver(function () {
      if (!root().firstChild) return
      // Affichée, même tard : ce script n'a plus rien à dire.
      observer.disconnect()
      window.removeEventListener('error', onError, true)
      failed = true
      hide()
    })
    observer.observe(root(), { childList: true })
  })
})()
