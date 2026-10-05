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
- Transfers on the same account are serialized by row locks anyway. With a small pool, excess requests wait in the app's queue (failing with 503 after `DB_CONNECT_TIMEOUT_MS`, 2 s by default) instead of holding connections and transactions inside Postgres.

With many instances, put PgBouncer (transaction pooling) in front of Postgres, so a large number of client connections maps onto a few server connections. The lock/statement/idle timeouts are sent as session parameters on connect; behind a transaction-pooling PgBouncer they would move to the role (`ALTER ROLE app SET …`).

## API

| Method | Path                                  | Success                                                                                                                                |
| ------ | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `POST` | `/api/v1/transfers`                   | `200 { transfer_id, status: "completed", from_account_id, to_account_id, amount }`                                                     |
| `GET`  | `/api/v1/accounts/{id}`               | `200 { account_id, balance }`                                                                                                          |
| `GET`  | `/api/v1/transfers/{idempotency_key}` | `200 { transfer_id, idempotency_key, from_account_id, to_account_id, amount, status, created_at }` (+ `reason` for rejected transfers) |

## Errors

Every non-2xx response has the same shape: `{ "status": "rejected" | "error", "reason": "..." }`.

| HTTP      | `status`   | When                                                                                                                                                                                                   |
| --------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 400       | `rejected` | Validation: `amount` must be a positive safe integer; ids and the key must be non-empty strings of at most 255 characters without NUL; unknown fields are rejected. `reason` names the failing fields. |
| 413 / 415 | `rejected` | Body over 100 KB / unsupported body charset (body-parser)                                                                                                                                              |
| 404       | `rejected` | Unknown account or idempotency key (GET endpoints)                                                                                                                                                     |
| 409       | `rejected` | The idempotency key was already used with different `from_account_id` / `to_account_id` / `amount`                                                                                                     |
| 422       | `rejected` | `insufficient funds`, `self-transfer not allowed`, `account not found`, `balance limit exceeded` (the recipient's balance would exceed 2^53 − 1)                                                       |
| 503       | `error`    | Database busy or unavailable (lock wait > `DB_LOCK_TIMEOUT_MS`, statement timeout, connection failure, deadlock after 3 attempts). Safe to retry **with the same idempotency key**.                    |
| 500       | `error`    | Unexpected error (details are logged, never returned)                                                                                                                                                  |

Every error is logged once by one global exception filter (Nest `Logger`), with the Postgres error code when there is one. Expected failures — 4xx and 503 (lock contention, outage) — are `warn` without a stack, so load or a failover does not flood the log; 500 is `error` with the stack, and a balance `CHECK` violation is tagged as a bug.

## Idempotency

- The first request with a key executes and stores its outcome — completed **or** rejected (insufficient funds, self-transfer, unknown account). Validation errors (400) are not stored.
- A repeat with the same key and the same `from_account_id`, `to_account_id`, `amount` returns the stored response and never moves money again. A stored rejection stays rejected even if the balance was topped up since; use a new key for a new attempt.
- The same key with different data returns 409.
- Concurrent requests with one key: the unique index on `idempotency_key` makes the second `INSERT` wait for the first transaction; it then replays the first outcome (or gets 409).

## How a transfer runs

One short `READ COMMITTED` transaction:

1. `SELECT … FROM accounts WHERE id IN (from, to) ORDER BY id FOR UPDATE` — both rows locked, always in id order, so two opposite transfers cannot deadlock.
2. Decide the outcome while the rows are locked (missing account → `account not found`; balance < amount → `insufficient funds`; recipient balance + amount > 2^53 − 1 → `balance limit exceeded`).
3. `INSERT INTO transfers … ON CONFLICT (idempotency_key) DO NOTHING` with the final outcome. No row returned → another request owns the key → roll back (nothing changed yet) and replay its outcome.
4. Completed → debit and credit with `balance = balance ± amount`; `COMMIT`.

`CHECK (balance >= 0)` and `CHECK (balance <= 2^53 − 1)` constraints are the last line of defence (balances are read as exact JS numbers). Deadlocks / serialization failures retry the whole transaction (3 attempts, 10–50 ms jitter). Lock waits, statements and idle transactions are bounded by `DB_LOCK_TIMEOUT_MS`, `DB_STATEMENT_TIMEOUT_MS`, `DB_IDLE_IN_TX_TIMEOUT_MS`.

**Trade-offs**

- `transfers` has no foreign keys to `accounts`: rejected `account not found` requests are stored for idempotency and reference missing ids. Money only moves under row locks on existing accounts.
- Rejected requests write rows — in production add rate limiting and a retention period (TTL) for idempotency keys.
- A concurrent duplicate with the same key but different accounts holds its own account locks while waiting for the key (milliseconds, client bug only). Avoiding it needs an insert-first design (mutable records) or advisory locks — not worth the complexity here.
- Records are immutable: the `app` role has only `SELECT, INSERT` on `transfers` and cannot insert or delete accounts.
- `from_account_id == to_account_id` is checked first, without touching accounts: a self-transfer to a non-existent account answers `self-transfer not allowed`, not `account not found`.

## Concurrency guarantees and how they are tested

| Guarantee                                                                                                                                                                                                             | Test                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Money is conserved and every account reconciles: final balance = initial − successful debits + successful credits                                                                                                     | `test/concurrency/load.e2e-spec.ts` — 300 overlapping transfers incl. 50 opposite-direction pairs, seeded (`LOAD_SEED`)                    |
| A hot account is debited exactly as far as its balance allows                                                                                                                                                         | same file — 50 concurrent debits of 30 from 1000 → 33 succeed                                                                              |
| Every concurrent idempotency path: waiter on a committed key (same / different data), on a rolled-back key, concurrent self-transfers; a duplicate replays the stored outcome even when its own decision would differ | `test/concurrency/forced-interleavings.e2e-spec.ts` — interleavings forced with a held transaction and `pg_locks` polling, not timing luck |
| A connection killed mid-transfer (restart / failover) → 503, nothing stored; the retry with the same key executes once; the process keeps running                                                                     | `test/db/connection-loss.e2e-spec.ts` — `pg_terminate_backend` on a backend waiting on a lock and on one idle in a transaction             |
| No in-memory coordination: two app instances on one DB, every account reconciles, same key on both → one transfer                                                                                                     | `test/concurrency/multi-instance.e2e-spec.ts`                                                                                              |

**Connection pool sizing.** Each instance opens up to `DB_POOL_MAX` (default 10) connections. Keep `instances × DB_POOL_MAX ≤ max_connections − reserve` (Postgres default `max_connections` is 100); beyond a handful of instances put PgBouncer (transaction pooling) in front. A bigger pool does not speed up a hot account — its transfers are serialized by the row lock.

**Running the concurrency tests.** Jest runs e2e files in parallel, each with its own Postgres container — locally that is several containers at once, so the load test is slower; the assertions do not depend on timing.

**E2E test layout.** `test/api/` — HTTP contract (accounts, transfer outcomes, idempotency, validation); `test/concurrency/` — forced interleavings, load, two instances; `test/db/` — migrations and grants, seed, startup, lock timeout, connection loss. Shared setup and helpers live in `test/support/` (`useTestEnv`, `whileHeld`, `createAccounts`, …).

**Running the concurrency tests on CI.** They are written for local runs. On CI: Docker must be available for testcontainers; shared runners are slower, so the test app keeps generous lock / connect timeouts (10 s, with `statement_timeout` above them because lock waits count toward it) to stop queueing from turning into 503; keep `LOAD_SEED` fixed so a failure reproduces locally; the load test asserts invariants, never timings, so latency numbers it logs are informational only.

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

## Сопроводительное описание

> Что бы вы добавили или изменили для продакшена.

Если представить что этот демо-проект должен быть запущен в production то с позиции дизайна тут не хватает следующих вещей:

- Observability & Monitoring, который наблюдает за сервисом. Отслеживание времени локов, их обрывов, число ретраев для транcферов и тд. Имея эти инструменты можно будет в дальнейшем принимать решения по корректному масштабированию. Дополнительно можно настроить алерты, на случай если сервис чувствует себя нехорошо.

- Корректные структурированные логи, которые уходят во внешние системы. Логирование ошибок во внешние системы, к примеру Sentry, что тоже позволит видеть и анализировать состояние системы.

- CI / CD, чтобы каждое изменение и релиз доставлялись автоматически а не вручную.

- Таблица трансферов служит историей переводов, но я бы добавил еще audit таблицу (или внешние решения для хранения аудит записей). Это позволит иметь append-only журнал действий с отдельными правами, чтобы видеть подделку.

- Безопасность. Так как сфера финансов чувствительная, то весь процесс разработки и выпуска изменений должен оцениваться и с позиции безопасности.

  - К безопасности можно добавить механизмы авторизации и аутентификации. К примеру, сейчас любой пользователь имеет возможность сделать любой перевод. Минимум from аккаунт должен принадлежать вызывающему.

- Работа с деньгами. Эта часть системы является критическим ядром, следовательно к ней должны применяться более строгие требования (тестовое покрытие, ревью и т.д.). В тестовом задании были приняты решения по формату хранения денег в зависимости от вводных в самом задании. В реальном приложении могут быть другие вводные данные, к примеру, поддержка криптовалют (для нее следует использовать структуру NUMERIC(78,0) в Postgres, передавать суммы в строках и корректно парсить), что приведет к переработке хранения и обработки денежных данных.

- Добавить сверку балансов как отдельную job по крону, чтобы вовремя ловить и править ошибки.

> Почему выбрали именно этот фреймворк и библиотеки (в том числе для работы с PostgreSQL).

Решения по выбору стека задокументированы в секции Stack.

> Ваши мысли об инфраструктуре, деплое и масштабировании этого сервиса.

- Сервис сейчас stateless, вся координация идет через базу. Это открывает возможность для горизонтального масштабирования и добавления инстансов.

- Managed Postgres. В таком случае оркестрация базы легла бы на плечи облачного провайдера и мы могли бы получить бенефиты из коробки: бэкапы, recovery, автоматический failover.

- PgBouncer (transaction pooling) можно использовать когда инстансы × DB_POOL_MAX не помещается в max_connections. Экономит соединения, но не масштабирует базу. Таймауты сессии в таком случае переносятся на роль.

- Данные будут расти, особенно transfers. В качестве cleanup можно добавить ключам идемпотентности TTL, чтобы отдельно производить чистку expired записей из таблицы.

- Горизонтально можно масштабировать и базу используя read реплики для чтения и шардирование

- CI: lint, typecheck, unit, e2e на testcontainers
  - Важен порядок выполнения, миграции должны происходить раньше, чем стартует приложение.

- Роли и секреты не должны объявляться в самом приложении, а должны браться из инфраструктуры (Terraform / IAM и тд)

> Какие компромиссы вы приняли и почему.

Модель данных:

- Отказы хранятся в transfers, без FK на accounts. Иначе повтор ключа после account not found с исправленным счётом выполнил бы перевод, а ТЗ требует 409

- transfers одновременно история и хранилище ключей. Проще для тестового. Цена: ключи нельзя чистить по TTL без потери истории

- Деньги хранятся как bigint, читаются в JS number, только фиат. Простой код и JSON-числа, как в ТЗ. Отсюда следует ограничение потолок 2^53 − 1 (при разработке появился кейс balance limit exceeded, которого нет в ТЗ), для крипты нужен NUMERIC(78,0) и суммы строками

- Id и ключ до 255 символов т.к. уникальный индекс не принимает записи длиннее ~2,7 КБ

Конкурентность:

- READ COMMITTED + FOR UPDATE, а не SERIALIZABLE. Защищает лок, а более строгий уровень добавил бы только ретраи на 40001. Корректность держится на том, что все пути лочат строки в порядке id.

- Дубликат с тем же ключом, но другими счетами держит свои локи, пока ждёт ключ. Альтернативы insert-first или advisory locks.

- Таймауты и размер пула выбраны по умолчанию, а не подобраны нагрузкой. Чтобы вычислить реальные значения, нужно проводить нагрузочное тестирование.
