#!/usr/bin/env bash
# Déploiement automatisé du client TV2026 sur une TV Samsung Tizen 5.5+
# Prérequis :
#   1. Mode Développeur activé sur la TV Samsung (Apps -> 1 2 3 4 5 -> IP du PC -> redémarrage TV).
#   2. Tizen Studio CLI (`tizen` + `sdb`) installé localement et un profil de certificat Samsung configuré.
#
# Usage :
#   ./scripts/tizen-deploy.sh <IP_TV_SAMSUNG> [NOM_PROFIL_CERTIFICAT]
# Exemple :
#   ./scripts/tizen-deploy.sh 192.168.1.42 MonProfilSamsung

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
TIZEN_APP_DIR="$ROOT_DIR/tizen-app"
DIST_DIR="$TIZEN_APP_DIR/dist"

if [[ $# -lt 1 ]]; then
  echo "Usage : $0 <IP_TV_SAMSUNG> [NOM_PROFIL_CERTIFICAT]"
  echo "Exemple : $0 192.168.1.42 MonProfilSamsung"
  exit 1
fi

TV_IP="$1"
PROFILE="${2:-}"

if ! [[ "$TV_IP" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
  echo "ERREUR : Adresse IPv4 invalide : '$TV_IP' (exemple attendu : 192.168.1.42)"
  exit 1
fi
IFS='.' read -r o1 o2 o3 o4 <<< "$TV_IP"
if (( 10#$o1 > 255 || 10#$o2 > 255 || 10#$o3 > 255 || 10#$o4 > 255 )); then
  echo "ERREUR : Octet IPv4 hors plage (0-255) dans '$TV_IP'"
  exit 1
fi

if [[ -n "$PROFILE" ]] && ! [[ "$PROFILE" =~ ^[a-zA-Z0-9._-]+$ ]]; then
  echo "ERREUR : Nom de profil certificat invalide : '$PROFILE'"
  exit 1
fi

# Ajouter les emplacements courants de Tizen Studio CLI si absent du PATH
for candidate in \
  "$HOME/tizen-studio/tools/ide/bin" \
  "$HOME/tizen-studio/tools" \
  "/opt/tizen-studio/tools/ide/bin" \
  "/opt/tizen-studio/tools"; do
  if [[ -d "$candidate" ]]; then
    PATH="$candidate:$PATH"
  fi
done
export PATH

echo "==> 1/4 Vérification et empaquetage de tizen-app/"
node "$TIZEN_APP_DIR/build-wgt.mjs"

if ! command -v tizen >/dev/null 2>&1 || ! command -v sdb >/dev/null 2>&1; then
  echo ""
  echo "ERREUR : Les outils 'tizen' et/ou 'sdb' (Tizen Studio CLI) sont introuvables."
  echo "Installez Tizen Studio sur Windows ou Linux (avec TV Extensions + Samsung Certificate Extension)"
  echo "puis consultez docs/samsung-tizen-install.md pour signer et envoyer le paquet TV2026.wgt."
  exit 2
fi

echo "==> 2/4 Connexion SDB à la TV Samsung ($TV_IP:26101)"
sdb disconnect "$TV_IP:26101" >/dev/null 2>&1 || true
sdb connect "$TV_IP:26101"

DEVICE_ID="$(sdb devices | awk -v target="${TV_IP}:26101" '$1 == target && $2 == "device" { print $1; exit }')"
if [[ -z "$DEVICE_ID" ]]; then
  echo "ERREUR : Impossible de détecter la TV $TV_IP dans 'sdb devices'."
  echo "Vérifiez que le Mode Développeur est activé sur la TV avec l'IP de ce PC et que la TV a été redémarrée."
  sdb devices
  exit 3
fi
echo "    TV détectée : $DEVICE_ID"

echo "==> 3/4 Signature du paquet Tizen (.wgt)"
mkdir -p "$DIST_DIR"
rm -f "$DIST_DIR"/TV2026-signed.wgt

# Préparer un répertoire propre avec js/loader.js stampé (EMBEDDED_HASH réel)
STAGE_DIR="$(mktemp -d)"
SIGNED_OUT_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR" "$SIGNED_OUT_DIR"' EXIT
node "$TIZEN_APP_DIR/build-wgt.mjs" --stage-dir "$STAGE_DIR"

if [[ -n "$PROFILE" ]]; then
  tizen package -t wgt -s "$PROFILE" -o "$SIGNED_OUT_DIR" -- "$STAGE_DIR"
else
  tizen package -t wgt -o "$SIGNED_OUT_DIR" -- "$STAGE_DIR"
fi

SIGNED_WGT="$(find "$SIGNED_OUT_DIR" -maxdepth 1 -name '*.wgt' -type f | head -n 1)"
if [[ -z "$SIGNED_WGT" ]]; then
  echo "ERREUR : Aucun fichier .wgt signé généré par tizen package."
  exit 4
fi
cp "$SIGNED_WGT" "$DIST_DIR/TV2026-signed.wgt"
echo "    Paquet signé : $DIST_DIR/TV2026-signed.wgt"

echo "==> 4/4 Installation sur la TV Samsung ($DEVICE_ID)"
tizen install -n "TV2026-signed.wgt" -t "$DEVICE_ID" -- "$DIST_DIR"

echo ""
echo "Installation terminée ! Ouvrez Zapp dans le menu Apps de votre TV Samsung."
echo "Lors du premier lancement, saisissez l'IP de votre PC et le code PIN à 6 chiffres affiché dans Zapp, sur le PC."
