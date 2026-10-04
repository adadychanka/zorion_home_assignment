# Zorion Wallet — Transfer Service

API service for transfers between wallet accounts (Node.js, TypeScript, PostgreSQL).

## Stack

| Layer           | Choice                                                                        | Why                                                                                                                                                                                                                                               |
| --------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework       | NestJS 11 (Express adapter)                                                   | Matches the target stack; DI/modules/pipes keep the code conventional as it grows. Express for ecosystem compatibility — throughput is bound by Postgres row locks, not the HTTP layer.                                                           |
| Validation      | zod + nestjs-zod                                                              | One schema yields both the TS type and runtime validation; strict by default (no `"100"` → `100` coercion). Unknown fields are rejected with 400.                                                                                                 |
| Database access | Kysely + `pg`                                                                 | Type-checked SQL (tables, columns, result shapes) with explicit locking (`FOR UPDATE`) and `ON CONFLICT`; transactions with automatic commit/rollback/release. ORMs were rejected because they hide locks or encourage read-modify-write updates. |
| DB types        | kysely-codegen                                                                | Types are generated from the real schema, so code and DB cannot drift silently.                                                                                                                                                                   |
| Database        | PostgreSQL 18                                                                 | Row-level locks and constraints enforce the money invariants.                                                                                                                                                                                     |
| Migrations      | Kysely Migrator, separate `migrate` container                                 | Runs once before the app starts; the app uses a DB role without DDL rights. Safe with many app instances.                                                                                                                                         |
| Tests           | Jest + testcontainers                                                         | Integration tests against a real Postgres — concurrency cannot be tested against mocks.                                                                                                                                                           |
| Code quality    | ESLint (typescript-eslint strict type-checked), Prettier, husky + lint-staged | `no-floating-promises` catches queries that would run outside a transaction.                                                                                                                                                                      |

### Money

Money is stored as integers in minor units, never floats; fiat only for now.

Balances are `bigint` in Postgres and `number` in TypeScript, not `BigInt`. The API contract uses JSON numbers, and `JSON.parse` already loses precision above `2^53 − 1`, so a `BigInt` inside the service would not make the API more precise — it would only add conversions at every boundary (`JSON.stringify` cannot serialize `BigInt`). Arithmetic runs in SQL (`balance = balance - $1`), exact in `bigint`. The int8 parser throws instead of silently rounding, and transfer amounts must be safe integers.

Crypto amounts (18 decimals) would need `NUMERIC(78,0)` columns and string amounts in the API — see the production notes added in a later session.

## Running

```bash
docker compose up --build
curl localhost:3000/api/v1/accounts/acc_1
# {"account_id":"acc_1","balance":1000}
```

`docker compose up` starts three services:

1. `db` — PostgreSQL 18. On the first start it creates two roles: `migrator` (may change the schema) and `app` (may only read and write rows).
2. `migrate` — applies migrations as `migrator`, seeds `acc_1`…`acc_10` with 1000 each (idempotent: existing balances are kept), then exits.
3. `app` — the API on port 3000, connected as `app`; starts only after `migrate` succeeded.

Reset all data: `docker compose down -v`.

### Database connections

Each app instance keeps a pool of at most `DB_POOL_MAX` connections (default 10, the `pg` default; not tuned yet — to be sized by load testing). The pool is kept small on purpose:

- Postgres runs only about as many queries at once as it has CPU cores; extra active connections add contention, not throughput.
- `max_connections` (100 by default) is shared by all instances, so `instances × DB_POOL_MAX` must fit with room for migrations and admin sessions.
- Transfers on the same account are serialized by row locks anyway. With a small pool, excess requests wait in the app's queue (failing after 5 s) instead of holding connections and transactions inside Postgres.

With many instances, put PgBouncer (transaction pooling) in front of Postgres, so a large number of client connections maps onto a few server connections.

## Development

```bash
cp .env.example .env
docker compose up -d db migrate
npm install
npm run start:dev
```

The database is published on `localhost:5433` (override with `DB_HOST_PORT`), so a local Postgres on 5432 does not conflict.

Migrations always run through the `migrate` service, as the `migrator` role. After adding a migration, apply it and regenerate the DB types:

```bash
docker compose run --rm --build migrate
npm run db:codegen
```

| Command                                 | Purpose                                                                                |
| --------------------------------------- | -------------------------------------------------------------------------------------- |
| `npm test`                              | Unit tests                                                                             |
| `npm run test:e2e`                      | Integration tests (needs Docker; each file starts its own Postgres via testcontainers) |
| `npm run lint` / `npm run format:check` | ESLint / Prettier                                                                      |
| `npm run db:codegen`                    | Regenerate `src/db/db.types.ts` from the running DB                                    |
