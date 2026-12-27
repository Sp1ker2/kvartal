#!/bin/sh
# Creates .env with random passwords. Never changes the values already there.
set -eu
cd "$(dirname "$0")"
umask 077
touch .env
for name in POSTGRES_PASSWORD OPERATOR_PASSWORD; do
  grep -q "^$name=" .env || echo "$name=$(openssl rand -hex 16)" >> .env
done
echo ".env is ready"
