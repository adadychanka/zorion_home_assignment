import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

export interface TransferBody {
  idempotency_key: string;
  from_account_id: string;
  to_account_id: string;
  amount: number;
}

/** A transfer request body with a fresh idempotency key unless one is given. */
export function transfer(
  from: string,
  to: string,
  amount: number,
  key: string = randomUUID(),
): TransferBody {
  return { idempotency_key: key, from_account_id: from, to_account_id: to, amount };
}

/** `object`, not TransferBody: validation tests send malformed bodies on purpose. */
export function postTransfer(app: INestApplication, body: object): request.Test {
  return request(app.getHttpServer()).post('/api/v1/transfers').send(body);
}

/** The path is sent as given (no encoding), so tests control exactly what reaches the router. */
export function get(app: INestApplication, path: string): request.Test {
  return request(app.getHttpServer()).get(path);
}

export function statuses(responses: readonly { status: number }[]): number[] {
  return responses.map((r) => r.status);
}
