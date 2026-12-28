#!/bin/sh
# Every service has its own database and its own role: it cannot read the
# others, and it is not a superuser. Runs by itself for a new database. For an
# old one, after ./setup.sh:
#   docker compose up -d --wait postgres
#   docker compose exec postgres sh /docker-entrypoint-initdb.d/roles.sh
set -eu
own() { # database and role, password
  psql -v ON_ERROR_STOP=1 -q -U postgres -d postgres -v name="$1" -v password="$2" <<'SQL'
SELECT format('CREATE ROLE %I', :'name') WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'name') \gexec
ALTER ROLE :"name" LOGIN PASSWORD :'password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
SELECT format('CREATE DATABASE %I', :'name') WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'name') \gexec
ALTER DATABASE :"name" OWNER TO :"name";
REVOKE ALL ON DATABASE :"name" FROM PUBLIC;
SQL
  # What was made before the roles existed.
  psql -v ON_ERROR_STOP=1 -q -U postgres -d "$1" -v name="$1" <<'SQL'
SELECT format('ALTER TABLE %s OWNER TO %I', oid::regclass, :'name') FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') \gexec
SELECT format('ALTER FUNCTION %s OWNER TO %I', oid::regprocedure, :'name') FROM pg_proc WHERE pronamespace = 'public'::regnamespace \gexec
SQL
}
own orders "$ORDERS_DB_PASSWORD"
own payments "$PAYMENTS_DB_PASSWORD"
own dispatch "$DISPATCH_DB_PASSWORD"
own gateway "$GATEWAY_DB_PASSWORD"
