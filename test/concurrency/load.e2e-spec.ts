import { postTransfer, transfer, type TransferBody } from '../support/api';
import { balancesOf, createAccounts, totalBalance } from '../support/db';
import { PATIENT_TIMEOUTS, useTestEnv } from '../support/env';
import { pickOne, randomInt, seededRandom } from '../support/random';
import { expectedBalances } from '../support/reconcile';

const SEED = Number(process.env.LOAD_SEED ?? 20261004);

/**
 * 300 transfers over `ids`: 50 opposite pairs a→b / b→a (the classic deadlock shape) and
 * 200 random ones. Amounts go up to 300, so some hit insufficient funds. Deterministic
 * for a given seed, so a failure can be replayed with LOAD_SEED.
 */
function planLoad(seed: number, ids: readonly string[]): TransferBody[] {
  const random = seededRandom(seed);
  const distinctPair = (): [string, string] => {
    const from = pickOne(random, ids);
    let to = pickOne(random, ids);
    while (to === from) to = pickOne(random, ids);
    return [from, to];
  };

  const planned: TransferBody[] = [];
  for (let i = 0; i < 50; i += 1) {
    const [a, b] = distinctPair();
    const amount = randomInt(random, 1, 300);
    planned.push(transfer(a, b, amount), transfer(b, a, amount));
  }
  for (let i = 0; i < 200; i += 1) {
    const [from, to] = distinctPair();
    planned.push(transfer(from, to, randomInt(random, 1, 300)));
  }
  return planned;
}

/** Informational only: the tests assert invariants, never timings. */
function logLatency(latenciesMs: readonly number[], totalMs: number): void {
  const sorted = [...latenciesMs].sort((x, y) => x - y);
  const pct = (p: number): number =>
    sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
  console.info(
    `load seed=${String(SEED)} n=${String(sorted.length)} total=${String(totalMs)}ms ` +
      `p50=${String(pct(0.5))}ms p95=${String(pct(0.95))}ms max=${String(sorted.at(-1) ?? 0)}ms`,
  );
}

describe('concurrency: invariants under load', () => {
  // Generous waits: queueing under load must not turn into 503s.
  const env = useTestEnv({ appEnv: PATIENT_TIMEOUTS });
  const post = (body: TransferBody) => postTransfer(env.app, body);

  it(`conserves money and reconciles every account (seed ${String(SEED)})`, async () => {
    const ids = await createAccounts(
      env.admin,
      Array.from({ length: 10 }, () => 1000),
    );
    const before = await totalBalance(env.admin, ids);
    const planned = planLoad(SEED, ids);

    const started = Date.now();
    const results = await Promise.all(
      planned.map(async (body) => {
        const t0 = Date.now();
        const res = await post(body);
        return { body, res, ms: Date.now() - t0 };
      }),
    );
    logLatency(
      results.map((r) => r.ms),
      Date.now() - started,
    );

    // Only 200 and 422 insufficient funds are acceptable.
    for (const { res } of results) {
      if (res.status !== 200) {
        expect(res.status).toBe(422);
        expect(res.body).toEqual({ status: 'rejected', reason: 'insufficient funds' });
      }
    }
    expect(results.some((r) => r.res.status === 200)).toBe(true);

    // Reconcile: every 200 moved its amount exactly once; every 422 moved nothing.
    const actual = await balancesOf(env.admin, ids);
    const sent = results.map(({ body, res }) => ({ ...body, httpStatus: res.status }));
    expect(actual).toEqual(expectedBalances(new Map(ids.map((id) => [id, 1000])), sent));
    for (const value of actual.values()) expect(value).toBeGreaterThanOrEqual(0);
    expect(await totalBalance(env.admin, ids)).toBe(before);

    // One stored record per request, with the outcome the client saw.
    const stored = await env.admin
      .selectFrom('transfers')
      .select(['idempotency_key', 'status'])
      .where(
        'idempotency_key',
        'in',
        planned.map((p) => p.idempotency_key),
      )
      .execute();
    expect(stored).toHaveLength(planned.length);
    const statusByKey = new Map(stored.map((s) => [s.idempotency_key, s.status]));
    for (const { body, res } of results) {
      expect(statusByKey.get(body.idempotency_key)).toBe(
        res.status === 200 ? 'completed' : 'rejected',
      );
    }
  });

  it('hot account: 50 concurrent debits of 30 from 1000 → exactly 33 succeed', async () => {
    const [hot] = await createAccounts(env.admin, [1000]);
    const recipients = await createAccounts(
      env.admin,
      Array.from({ length: 50 }, () => 0),
    );

    const responses = await Promise.all(recipients.map(async (to) => post(transfer(hot, to, 30))));

    const rejected = responses.filter((r) => r.status === 422);
    expect(responses.filter((r) => r.status === 200)).toHaveLength(33);
    expect(rejected).toHaveLength(17);
    for (const r of rejected) {
      expect(r.body).toEqual({ status: 'rejected', reason: 'insufficient funds' });
    }
    expect(await totalBalance(env.admin, [hot])).toBe(10);
    expect(await totalBalance(env.admin, recipients)).toBe(990);
  });
});
