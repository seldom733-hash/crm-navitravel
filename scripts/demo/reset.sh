#!/usr/bin/env bash
# Пересоздаёт демо-базу Navitravel CRM и загружает демо-данные.
#   DATABASE_URL берётся из backend/.env; бэкенд должен быть ОСТАНОВЛЕН — скрипт
#   поднимает его сам (START_BACKEND=0, чтобы пропустить) и ждёт готовности API.
# Требования: psql/dropdb/createdb, Node 20+, MinIO на :9000 (см. README).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BE="$ROOT/backend"
DEMO="$ROOT/scripts/demo"
set -a; source "$BE/.env"; set +a
DB_NAME="${DB_NAME:-$(node -e 'console.log(new URL(process.env.DATABASE_URL).pathname.slice(1))')}"
PSQL_URL="${DATABASE_URL%%\?*}"
ADMIN_URL="${PSQL_URL%/*}/postgres"

echo "== recreate database $DB_NAME"
psql "$ADMIN_URL" -qc "DROP DATABASE IF EXISTS \"$DB_NAME\" WITH (FORCE)"
psql "$ADMIN_URL" -qc "CREATE DATABASE \"$DB_NAME\""
cd "$BE"
npx prisma migrate deploy >/dev/null
npm run -s seed:geo >/dev/null
npm run -s seed:fx-rates >/dev/null
psql "$PSQL_URL" -q -f "$DEMO/dicts.sql" >/dev/null

if [ "${START_BACKEND:-1}" = "1" ]; then
  echo "== start backend (log: $BE/.demo-backend.log)"
  (nohup npx ts-node --transpile-only src/main.ts > "$BE/.demo-backend.log" 2>&1 &)
fi
for i in $(seq 1 80); do curl -s -o /dev/null "http://127.0.0.1:${PORT:-4000}/api/v1/auth/session" && break; sleep 3; done
sleep 4

echo "== demo data"
cd "$DEMO"
node users.js
node refdata.js
node deals.js
echo "== done. Логины: admin/admin123, director|finance|saleshead|manager1|manager2|operator / Navi2026!"
