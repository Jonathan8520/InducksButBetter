#!/usr/bin/env bash
# Installe la copie de secours des vignettes sur une VM Ubuntu qui a déjà Caddy.
#
#   sudo bash mirror/install.sh ibb.<ip-avec-tirets>.sslip.io
#
# Idempotent : relancer met à jour le programme et le bloc Caddy sans rien dupliquer.
# Le Caddyfile est sauvegardé avant modification ; une configuration invalide n'est jamais
# chargée (caddy validate avant caddy reload, qui ne coupe pas les connexions en cours).
set -euo pipefail

HOST="${1:?nom d hôte attendu, par ex. ibb.141-253-117-231.sslip.io}"
HERE="$(cd "$(dirname "$0")" && pwd)"
CADDYFILE=/etc/caddy/Caddyfile
BEGIN="# ibb-images debut"
END="# ibb-images fin"

[ "$(id -u)" -eq 0 ] || { echo "à lancer avec sudo" >&2; exit 1; }
[[ "$HOST" =~ ^[a-z0-9.-]+$ ]] || { echo "nom d hôte invalide : $HOST" >&2; exit 1; }

python3 -c "import PIL.features as f; assert f.check('webp')" 2>/dev/null \
  || DEBIAN_FRONTEND=noninteractive apt-get install -y -q python3-pil

id ibb-mirror >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin ibb-mirror
install -d -o ibb-mirror -g ibb-mirror -m 755 /srv/ibb-images
install -d -m 755 /opt/ibb-mirror
install -m 644 "$HERE/mirror.py" /opt/ibb-mirror/mirror.py
install -m 644 "$HERE/ibb-mirror.service" /etc/systemd/system/ibb-mirror.service
systemctl daemon-reload
systemctl enable ibb-mirror.service >/dev/null
systemctl restart ibb-mirror.service

# Bloc Caddy : public, lecture seule, seulement /i/*, /status.json et /ok.
caddy_block() {
	cat <<BLOCK
$BEGIN : copie de secours des vignettes InducksButBetter (public, lecture seule).
$HOST {
	handle /ok {
		header Access-Control-Allow-Origin *
		header Cache-Control no-store
		respond "ok" 200
	}
	handle /status.json {
		root * /srv/ibb-images
		header Access-Control-Allow-Origin *
		header Cache-Control no-cache
		file_server
	}
	handle /i/* {
		root * /srv/ibb-images
		header Cache-Control "public, max-age=604800"
		header Cross-Origin-Resource-Policy cross-origin
		header X-Content-Type-Options nosniff
		file_server
	}
	handle {
		respond 404
	}
}
$END
BLOCK
}

NEW="$(mktemp)"
trap 'rm -f "$NEW"' EXIT
# Retire l'ancien bloc s'il existe (et les lignes vides de fin), puis ajoute le nouveau.
awk -v b="$BEGIN" -v e="$END" 'index($0, b) == 1 {skip = 1} !skip {print} index($0, e) == 1 {skip = 0}' "$CADDYFILE" > "$NEW"
CLEAN="$(cat "$NEW")"
{ printf '%s\n\n' "$CLEAN"; caddy_block; } > "$NEW"

if ! cmp -s "$NEW" "$CADDYFILE"; then
  caddy validate --adapter caddyfile --config "$NEW" >/dev/null
  cp -p "$CADDYFILE" "$CADDYFILE.bak-$(date +%Y%m%d-%H%M%S)"
  cat "$NEW" > "$CADDYFILE"
  systemctl reload caddy
  echo "Caddy rechargé avec le bloc $HOST"
else
  echo "Caddy déjà à jour"
fi
systemctl --no-pager --lines=3 status ibb-mirror.service | head -5
