/**
 * Page d'appairage : ce que voit un téléphone sans session valide. Elle tient seule
 * (styles, logo et script en ligne, polices du système, script ES5 pour les vieux
 * navigateurs) et ne dit rien du PC, des sources ni de la bibliothèque.
 */
import { APPLE_TOUCH_ICON_URL } from './iconPng'

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!
  )
}

/** Shown when a browser opens a phone page without a valid paired session cookie. */
export function renderUnpairedHtml(message?: string, cspNonce?: string): string {
  const nonceAttr = cspNonce ? ` nonce="${escapeHtml(cspNonce)}"` : ''
  const msg = escapeHtml(
    message ??
      'Scanne le QR code de Zapp sur le PC (Réglages → Application) ou saisis le code à 6 chiffres affiché au même endroit.'
  )
  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<meta name="theme-color" content="#100d18" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
<meta name="apple-mobile-web-app-title" content="Zapp" />
<link rel="manifest" href="/manifest.webmanifest" />
<link rel="apple-touch-icon" href="${APPLE_TOUCH_ICON_URL}" />
<title>Zapp — Relier ce téléphone</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { margin: 0; background: #100d18; color: #f5f2fb; }
  /* Pas de centrage vertical : clavier ouvert, la page doit défiler sans rien couper. */
  body {
    font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
    font-size: 15px; line-height: 1.5;
    padding: 24px 16px;
    padding: calc(env(safe-area-inset-top) + 24px) calc(env(safe-area-inset-right) + 16px)
      calc(env(safe-area-inset-bottom) + 24px) calc(env(safe-area-inset-left) + 16px);
  }
  main { max-width: 360px; margin: 0 auto; }
  .brand { display: flex; align-items: center; justify-content: center; margin: 0 0 20px; }
  .brand svg { width: 44px; height: 44px; margin-right: 10px; }
  .brand span { font-size: 26px; font-weight: 800; letter-spacing: -0.02em; color: #ff7a59; }
  .card { background: #1a1626; border: 1px solid #2f2843; border-radius: 20px; padding: 20px 16px; }
  h1 { margin: 0 0 6px; font-size: 21px; line-height: 1.25; }
  p { margin: 0 0 12px; overflow-wrap: break-word; word-wrap: break-word; }
  .lede { color: #aaa3bf; }
  label { display: block; margin: 16px 0 6px; font-weight: 700; }
  input, button { display: block; width: 100%; border-radius: 12px; font-family: inherit; }
  input {
    height: 52px; padding: 0 12px; text-align: center;
    font-size: 24px; font-weight: 700; letter-spacing: 0.25em;
    background: #100d18; color: #f5f2fb; border: 1px solid #6e6588;
    -webkit-appearance: none; appearance: none;
  }
  input::placeholder { color: #6e6588; }
  input[aria-invalid] { border-color: #fca5a5; }
  input:focus, button:focus { outline: 3px solid #ff7a59; outline-offset: 2px; }
  .err { margin: 0; color: #fca5a5; min-height: 22px; padding: 6px 0; font-size: 14px; }
  button {
    min-height: 48px; border: 0; background: #ff7a59; color: #1b0c07;
    font-size: 16px; font-weight: 700; touch-action: manipulation;
  }
  button:disabled { opacity: 0.6; }
  noscript p { margin: 12px 0 0; color: #fca5a5; }
  /* Téléphone couché : la hauteur manque. */
  @media (max-height: 480px) {
    body { padding-top: 8px; padding-bottom: 8px; }
    main { max-width: 480px; }
    .brand { margin-bottom: 8px; }
    .brand svg { width: 28px; height: 28px; }
    .brand span { font-size: 20px; }
    .card { padding: 12px 16px; }
    label { margin-top: 4px; }
  }
</style>
</head>
<body>
<main>
  <div class="brand">
    <svg viewBox="0 0 512 512" aria-hidden="true" focusable="false">
      <rect width="512" height="512" rx="116" fill="#ff7a59"/>
      <polygon fill="#100d18" points="120,112 392,112 392,170 286,248 352,248 226,346 392,346 392,400 120,400 120,342 226,264 160,264 286,166 120,166"/>
      <circle cx="428" cy="88" r="28" fill="#3dd6c3"/>
    </svg>
    <span>Zapp</span>
  </div>
  <div class="card">
    <h1>Relie ce téléphone</h1>
    <p class="lede">Il n’est pas, ou n’est plus, appairé à Zapp sur le PC.</p>
    <p>${msg}</p>
    <form id="pinForm" autocomplete="off" novalidate>
      <label for="pinInput">Code à 6 chiffres</label>
      <input id="pinInput" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="one-time-code" placeholder="000000" aria-describedby="pinErr" />
      <div class="err" id="pinErr" role="alert"></div>
      <button id="pinBtn" type="submit">Connecter ce téléphone</button>
    </form>
    <noscript><p>Active JavaScript pour saisir le code, ou scanne le QR code.</p></noscript>
  </div>
</main>
<script${nonceAttr}>
(function () {
  var form = document.getElementById('pinForm');
  var input = document.getElementById('pinInput');
  var button = document.getElementById('pinBtn');
  var error = document.getElementById('pinErr');
  var sending = false;

  /* « Non valide » ne se dit que d'un code incomplet ou refusé, pas d'une panne. */
  function show(text, badCode) {
    error.textContent = text;
    if (badCode) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
  function fail(text, badCode) {
    sending = false;
    button.disabled = false;
    show(text, badCode);
  }
  function unreachable() {
    fail('PC injoignable. Vérifie le Wi-Fi et que Zapp est ouvert sur le PC, puis réessaie.');
  }

  input.oninput = function () {
    var digits = input.value.replace(/[^0-9]/g, '').slice(0, 6);
    if (digits !== input.value) input.value = digits;
    show('');
  };
  form.onsubmit = function (e) {
    e.preventDefault();
    if (sending) return;
    var pin = input.value;
    if (pin.length !== 6) {
      show('Saisis les 6 chiffres affichés dans Zapp sur le PC.', true);
      input.focus();
      return;
    }
    sending = true;
    button.disabled = true;
    show('');
    var request = new XMLHttpRequest();
    request.open('POST', '/pair-pin');
    request.setRequestHeader('Content-Type', 'application/json');
    request.timeout = 10000;
    request.onload = function () {
      if (request.status === 200) {
        location.replace('/');
        return;
      }
      var data = null;
      try { data = JSON.parse(request.responseText); } catch (ignored) {}
      fail((data && data.error) || 'Code PIN incorrect.', request.status === 403);
    };
    request.onerror = unreachable;
    request.ontimeout = unreachable;
    request.send(JSON.stringify({ pin: pin }));
  };
})();
</script>
</body>
</html>`
}
