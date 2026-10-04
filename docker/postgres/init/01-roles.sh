#!/bin/bash
# Creates two login roles: `migrator` owns the schema objects (DDL),
# `app` only reads and writes rows (DML). Runs once on an empty data volume.

# -e: stop on the first failing command; -u: an unset variable is an error
# (a missing password fails init instead of creating a role with an empty one);
# -o pipefail: a failure anywhere in a pipeline fails the whole pipeline.
set -euo pipefail

# Runs as the superuser over the local socket of the temporary init server.
# - ON_ERROR_STOP=1: by default psql keeps going after a failed statement and exits 0;
#   this makes the first SQL error abort init.
# - Passwords are passed as psql variables (-v) and inserted with :'name', which psql
#   quotes as a SQL literal, so a password containing ' cannot break or inject SQL.
# - The quoted heredoc delimiter ('EOSQL') turns off shell expansion inside the SQL.
psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v migrator_password="$MIGRATOR_DB_PASSWORD" \
  -v app_password="$APP_DB_PASSWORD" <<-'EOSQL'
  CREATE ROLE migrator LOGIN PASSWORD :'migrator_password';
  CREATE ROLE app LOGIN PASSWORD :'app_password';

  GRANT USAGE, CREATE ON SCHEMA public TO migrator;
  GRANT USAGE ON SCHEMA public TO app;

  -- Kysely's migration bookkeeping lives outside `public`: app gets no USAGE here,
  -- so it can neither read nor rewrite migration history.
  CREATE SCHEMA migrations AUTHORIZATION migrator;

  -- Every table/sequence migrator creates later is readable/writable by app.
  ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app;
  ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO app;
EOSQL
