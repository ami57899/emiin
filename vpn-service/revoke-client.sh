#!/usr/bin/env bash
set -Eeuo pipefail

APP_DIR="/opt/mansikvpn-vless"
CONFIG="$APP_DIR/xray/config.json"
CLIENT_NAME="${1:-}"

fail() {
  printf 'Ошибка: %s\n' "$1" >&2
  exit 1
}

[[ "$EUID" -eq 0 ]] || fail 'Запусти скрипт от root.'
[[ "$CLIENT_NAME" =~ ^[a-zA-Z0-9_-]{1,32}$ ]] || fail 'Укажи имя действующего клиента.'
[[ -f "$APP_DIR/.env" && -f "$CONFIG" ]] || fail 'Сначала установи сервер командой install.sh.'
command -v jq >/dev/null 2>&1 || fail 'Установи jq: sudo apt-get install jq.'
command -v flock >/dev/null 2>&1 || fail 'Не найдена утилита flock.'
docker compose version >/dev/null 2>&1 || fail 'Не найден Docker Compose plugin.'

cd "$APP_DIR"
exec 9>.client-management.lock
flock -x 9
if ! jq -e --arg name "$CLIENT_NAME" '.inbounds[0].settings.clients | any(.email == $name)' "$CONFIG" >/dev/null; then
  fail "Активный клиент $CLIENT_NAME не найден."
fi

read -r -p "Отозвать ключ клиента $CLIENT_NAME? [y/N] " CONFIRM
[[ "$CONFIRM" == "y" || "$CONFIRM" == "Y" ]] || fail 'Отзыв отменён.'

TMP_CONFIG="$(mktemp "$APP_DIR/xray/config.json.XXXXXX")"
BACKUP_CONFIG="$(mktemp "$APP_DIR/xray/config.json.backup.XXXXXX")"
trap 'rm -f "$TMP_CONFIG" "$BACKUP_CONFIG"' EXIT
cp -p "$CONFIG" "$BACKUP_CONFIG"

jq --arg name "$CLIENT_NAME" \
  '.inbounds[0].settings.clients |= map(select(.email != $name))' \
  "$CONFIG" > "$TMP_CONFIG" || fail 'Не удалось обновить конфигурацию.'
chmod 600 "$TMP_CONFIG"
mv "$TMP_CONFIG" "$CONFIG"

restore_config() {
  cp -p "$BACKUP_CONFIG" "$CONFIG"
  docker compose restart xray >/dev/null 2>&1 || true
}

if ! docker compose run --rm --no-deps xray run -test -c /etc/xray/config.json; then
  restore_config
  fail 'Xray отклонил конфигурацию; изменения отменены.'
fi
if ! docker compose restart xray; then
  restore_config
  fail 'Не удалось перезапустить Xray; изменения отменены.'
fi
if ! docker compose ps --status running --quiet xray | grep -q .; then
  restore_config
  fail 'Xray не запустился после отзыва; изменения отменены.'
fi

printf 'Ключ %s отозван.\n' "$CLIENT_NAME"
