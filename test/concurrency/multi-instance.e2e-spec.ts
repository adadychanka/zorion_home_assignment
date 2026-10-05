import { postTransfer, transfer, type TransferBody } from '../support/api';
import { balancesOf, createAccounts, totalBalance } from '../support/db';
import { PATIENT_TIMEOUTS, useTestEnv } from '../support/env';
import { pickOne, randomInt, seededRandom } from '../support/random';
import { expectedBalances } from '../support/reconcile';

describe('horizontal scaling: two app instances, one database', () => {
  // Two Nest containers → two pools, no shared memory: like two pods.
  const env = useTestEnv({ instances: 2, appEnv: PATIENT_TIMEOUTS });
  const postTo = (instance: number, body: TransferBody) => postTransfer(env.apps[instance]!, body);

  it('conserves money and reconciles every account with requests spread across instances', async () => {
    const random = seededRandom(7);
    const ids = await createAccounts(
      env.admin,
      Array.from({ length: 6 }, () => 1000),
    );
    const before = await totalBalance(env.admin, ids);

    // Plan first (deterministic from the seed), then fire everything at once.
    const planned = Array.from({ length: 120 }, () => {
      const from = pickOne(random, ids);
      let to = pickOne(random, ids);
      while (to === from) to = pickOne(random, ids);
      return transfer(from, to, randomInt(random, 1, 200));
    });
    const responses = await Promise.all(planned.map(async (body, i) => postTo(i % 2, body)));

    expect(responses.every((r) => r.status === 200 || r.status === 422)).toBe(true);
    const sent = planned.map((body, i) => ({ ...body, httpStatus: responses[i]!.status }));
    expect(await balancesOf(env.admin, ids)).toEqual(
      expectedBalances(new Map(ids.map((id) => [id, 1000])), sent),
    );
    expect(await totalBalance(env.admin, ids)).toBe(before);
  });

  it('the same key sent to both instances at once executes exactly once', async () => {
    const [from, to] = await createAccounts(env.admin, [1000, 1000]);
    const bodies = Array.from({ length: 20 }, () => transfer(from, to, 10));

    const pairs = await Promise.all(
      bodies.map(async (body) => Promise.all([postTo(0, body), postTo(1, body)])),
    );

    for (const [first, second] of pairs) {
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(second.body.transfer_id).toBe(first.body.transfer_id);
    }
    expect(await totalBalance(env.admin, [from])).toBe(1000 - 20 * 10);
    expect(await totalBalance(env.admin, [to])).toBe(1000 + 20 * 10);
  });
});
