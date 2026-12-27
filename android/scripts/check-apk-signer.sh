#!/usr/bin/env bash
# Checks that APKs are signed, and by the publishing key: the SHA-256 of their signing
# certificate must be the one written in the fingerprint file (android/release-cert-sha256.txt).
#
#   check-apk-signer.sh <apksigner> <fingerprint file> <apk>...
#
# Android only installs an update signed with the key of the installed app: an APK published
# with another key (a secret replaced by mistake) would be downloaded by every device and then
# refused by each, with no reason given.
set -euo pipefail

apksigner="$1"
expected_file="$2"
shift 2

if [ "$#" -eq 0 ]; then
  echo "::error::Aucun APK à vérifier."
  exit 1
fi

# Lower case, without spaces or colons, nor the "SHA256:" label keytool prints before it.
normalise() { tr -d ' :\t\r\n' | tr 'A-Z' 'a-z' | sed 's/^sha-\{0,1\}256//'; }

expected="$( (grep -v '^[[:space:]]*#' "$expected_file" 2>/dev/null || true) | normalise)"
if [ -n "$expected" ] && ! printf '%s' "$expected" | grep -Eq '^[0-9a-f]{64}$'; then
  echo "::error::$expected_file : l'empreinte doit tenir en une ligne de 64 chiffres hexadécimaux (telle que keytool l'affiche après « SHA256: »)."
  exit 1
fi

for apk in "$@"; do
  # Fails on an unsigned APK.
  certs="$("$apksigner" verify --print-certs "$apk")"
  actual="$(printf '%s\n' "$certs" | sed -n 's/^.*certificate SHA-256 digest: *//p' | sort -u)"
  if [ "$(printf '%s\n' "$actual" | grep -c .)" != 1 ]; then
    echo "::error::$apk : un seul signataire attendu, trouvé : ${actual:-aucun}"
    exit 1
  fi
  actual="$(printf '%s' "$actual" | normalise)"
  if [ -z "$expected" ]; then
    echo "::error::Aucune empreinte dans $expected_file : rien n'est publié. Les APK construits sont signés avec le certificat $actual. Si c'est bien la clé de publication, écrivez cette valeur dans ce fichier (voir android/README.md, « Release »)."
    exit 1
  fi
  if [ "$actual" != "$expected" ]; then
    echo "::error::$apk est signé avec une autre clé que celle de publication (certificat $actual, attendu $expected) : rien n'est publié. Les appareils refuseraient cette mise à jour. Vérifiez le secret ANDROID_KEYSTORE_BASE64."
    exit 1
  fi
  echo "$apk : signé avec la clé de publication."
done
