#!/usr/bin/env bash
set -Eeuo pipefail

INSTALL_DIR="/opt/mansikvpn-vless"
DOMAIN="${1:-}"
SOURCE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

fail() {
  printf 'Ошибка: %s\n' "$1" >&2
  exit 1
}

[[ "$EUID" -eq 0 ]] || fail 'Запусти установщик от root: sudo bash install.sh vpn.example.com.'
[[ "$DOMAIN" =~ ^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$ ]] \
  || fail 'Укажи домен или поддомен, например vpn.example.com.'
command -v docker >/dev/null 2>&1 || fail 'Сначала установи Docker Engine и Docker Compose plugin.'
docker compose version >/dev/null 2>&1 || fail 'Не найден Docker Compose plugin (команда docker compose).'
[[ ! -e "$SOURCE_DIR/.env" ]] || fail 'Не копируй .env из исходного каталога. Удали его или перенеси комплект без секретов.'

if [[ "$SOURCE_DIR" != "$INSTALL_DIR" ]]; then
  if [[ -d "$INSTALL_DIR" ]] && [[ -n "$(find "$INSTALL_DIR" -mindepth 1 -maxdepth 1 -print -quit)" ]]; then
    fail "$INSTALL_DIR уже существует и не пуст. Установщик ничего не перезаписал."
  fi
  install -d -m 700 "$INSTALL_DIR"
  cp -a "$SOURCE_DIR/." "$INSTALL_DIR/"
fi

[[ -f "$INSTALL_DIR/docker-compose.yml" ]] || fail 'Не найден docker-compose.yml.'
[[ -f "$INSTALL_DIR/xray/config.json" ]] || fail 'Не найден шаблон Xray config.json.'
[[ ! -e "$INSTALL_DIR/.env" ]] || fail "$INSTALL_DIR/.env уже существует. Проверь текущую установку вручную."

chmod 700 "$INSTALL_DIR"
printf 'VPN_DOMAIN=%s\n' "$DOMAIN" > "$INSTALL_DIR/.env"
chmod 600 "$INSTALL_DIR/.env" "$INSTALL_DIR/xray/config.json"
cd "$INSTALL_DIR"

docker compose pull
docker compose up -d
if ! docker compose ps --status running --quiet xray | grep -q .; then
  docker compose logs --tail=40 xray >&2 || true
  fail 'Контейнер Xray не запустился. Проверь логи выше.'
fi
if ! docker compose ps --status running --quiet caddy | grep -q .; then
  docker compose logs --tail=40 caddy >&2 || true
  fail 'Контейнер Caddy не запустился. Проверь DNS, порты 80/443 и логи выше.'
fi

printf '\nMansikVPN VLESS запущен для домена %s.\n' "$DOMAIN"
printf 'Проверь, что DNS A-запись ведёт на этот VPS и TCP-порты 80/443 разрешены.\n'
printf 'Добавить бесплатный ключ: cd %s && sudo bash add-client.sh имя\n' "$INSTALL_DIR"
