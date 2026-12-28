#!/bin/sh
# Attacks the running system and checks that every attack fails.
set -u
cd "$(dirname "$0")"
url=${1:-http://localhost:8095}
bad=0
check() { # what, expected, got
  if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1: expected '$2', got '$3'"; bad=1; fi
}
code() { curl -s -o /dev/null -m 10 -w '%{http_code}' "$@"; }
header() { curl -sI "$1" | tr -d '\r' | grep -ic "^$2:"; }
inside() { service=$1; shift; docker compose exec -T "$service" "$@" >/dev/null 2>&1 && echo yes || echo no; }
sql() { docker compose exec -T -e PGPASSWORD="$2" postgres psql -h 127.0.0.1 -U "$1" -d "$3" -tAc "$4" >/dev/null 2>&1 && echo yes || echo no; }
. ./.env

asset=$(curl -s "$url/" | grep -oE '/[^"]+\.js' | grep -v theme | head -1)
for path in / "$asset"; do
  for name in Content-Security-Policy X-Content-Type-Options Permissions-Policy; do check "$name on $path" 1 "$(header "$url$path" $name)"; done
done
check "orders without a session" 401 "$(code "$url/api/orders")"
check "the control panel without a session" 401 "$(code "$url/api/control/state")"
check "a request from another site" 403 "$(code -X POST -H 'Origin: https://evil.example' -H 'Sec-Fetch-Site: cross-site' "$url/api/session")"
check "a body of 1 MB" 413 "$(head -c 1000000 /dev/zero | code -X POST --data-binary @- "$url/api/session")"
many=$(for _ in $(seq 40); do code -X POST -H 'Content-Type: application/json' -d '{"password":"guess"}' "$url/api/control/login"; echo; done | grep -c 429)
check "guessing the password is stopped" yes "$([ "$many" -gt 10 ] && echo yes || echo no)"

for s in payments orders dispatcher life gateway site; do
  check "$s does not run as root" no "$(inside $s sh -c '[ "$(id -u)" = 0 ]')"
  check "$s cannot change its files" no "$(inside $s sh -c 'touch /usr/local/bin/x || touch /etc/x')"
done
check "the site cannot reach the database" no "$(inside site nc -z -w 2 postgres 5432)"
check "payments cannot reach the internet" no "$(inside payments wget -q -T 3 -O /dev/null https://example.com)"
check "orders reads its own database" yes "$(sql orders "$ORDERS_DB_PASSWORD" orders 'SELECT 1')"
check "orders cannot open the database of payments" no "$(sql orders "$ORDERS_DB_PASSWORD" payments 'SELECT 1')"
check "no service is a superuser" no "$(sql payments "$PAYMENTS_DB_PASSWORD" payments "COPY (SELECT 1) TO PROGRAM 'true'")"
exit $bad
