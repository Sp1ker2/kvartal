#!/bin/sh
# Creates .env with a random password. Never overwrites an existing file.
set -eu
cd "$(dirname "$0")"
[ -f .env ] && { echo ".env already exists"; exit 0; }
umask 077
echo "POSTGRES_PASSWORD=$(openssl rand -hex 16)" > .env
echo ".env created"
