import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ZodValidationException } from 'nestjs-zod';
import { z } from 'zod';
import { ApiException } from './api-exception';
import { IdempotencyConflictError } from './domain-errors';
import { toHttpError } from './http-error';

const pgError = (code: string): Error => Object.assign(new Error(code), { code });

describe('toHttpError', () => {
  it('formats zod validation issues as one reason', () => {
    const result = z
      .strictObject({ amount: z.number({ error: 'must be a positive integer' }) })
      .safeParse({ extra: 1 });
    if (result.success) throw new Error('expected failure');
    expect(toHttpError(new ZodValidationException(result.error))).toEqual({
      httpStatus: 400,
      body: {
        status: 'rejected',
        reason: expect.stringContaining('amount: must be a positive integer'),
      },
      severity: 'warn',
    });
  });

  it('passes ApiException bodies through', () => {
    expect(toHttpError(new ApiException(422, 'insufficient funds'))).toEqual({
      httpStatus: 422,
      body: { status: 'rejected', reason: 'insufficient funds' },
      severity: 'warn',
    });
  });

  it('maps an idempotency conflict to 409', () => {
    expect(toHttpError(new IdempotencyConflictError())).toEqual({
      httpStatus: 409,
      body: { status: 'rejected', reason: 'idempotency key reused with different parameters' },
      severity: 'warn',
    });
  });

  it('wraps other Nest HTTP exceptions (malformed JSON, unknown route)', () => {
    expect(toHttpError(new BadRequestException('Unexpected token } in JSON'))).toEqual({
      httpStatus: 400,
      body: { status: 'rejected', reason: 'Unexpected token } in JSON' },
      severity: 'warn',
    });
    expect(toHttpError(new NotFoundException('Cannot GET /nope')).httpStatus).toBe(404);
  });

  it('keeps the 4xx status of body-parser errors (http-errors)', () => {
    const tooLarge = Object.assign(new Error('request entity too large'), {
      status: 413,
      expose: true,
    });
    expect(toHttpError(tooLarge)).toEqual({
      httpStatus: 413,
      body: { status: 'rejected', reason: 'request entity too large' },
      severity: 'warn',
    });
  });

  it.each(['40P01', '40001', '55P03', '57014', 'ECONNREFUSED', '57P01', '57P03', '53300', '08006'])(
    'maps %s to 503',
    (code) => {
      expect(toHttpError(pgError(code))).toEqual({
        httpStatus: 503,
        body: { status: 'error', reason: 'service temporarily unavailable, retry later' },
        code,
        severity: 'warn',
      });
    },
  );

  it('keeps the driver message for the log when a 503 has no error code', () => {
    expect(toHttpError(new Error('Connection terminated unexpectedly'))).toEqual({
      httpStatus: 503,
      body: { status: 'error', reason: 'service temporarily unavailable, retry later' },
      severity: 'warn',
      note: 'Connection terminated unexpectedly',
    });
  });

  it('maps a CHECK violation to 500 and tags it as a bug for the log', () => {
    const error = Object.assign(new Error('violates check'), {
      code: '23514',
      constraint: 'accounts_balance_non_negative',
    });
    expect(toHttpError(error)).toEqual({
      httpStatus: 500,
      body: { status: 'error', reason: 'internal error' },
      code: '23514',
      severity: 'error',
      note: 'CHECK constraint accounts_balance_non_negative violated (bug)',
    });
  });

  it.each([pgError('42501'), new Error('boom'), 'a string'])('maps unknown %p to 500', (error) => {
    expect(toHttpError(error)).toMatchObject({
      httpStatus: 500,
      body: { status: 'error', reason: 'internal error' },
      severity: 'error',
    });
  });

  it('prints a repeated message for the same field once', () => {
    const result = z
      .strictObject({ amount: z.number().int({ error: 'bad' }).max(1, { error: 'bad' }) })
      .safeParse({ amount: 2 ** 53 });
    if (result.success) throw new Error('expected failure');
    expect(toHttpError(new ZodValidationException(result.error)).body.reason).toBe('amount: bad');
  });
});
