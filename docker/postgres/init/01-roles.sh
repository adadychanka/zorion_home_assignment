#!/bin/bash
# Creates two login roles: `migrator` owns the schema objects (DDL),
# `app` only reads and writes rows (DML). Runs once on an empty data volume.
set -euo pipefail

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
