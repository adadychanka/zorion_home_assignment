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
    });
  });

  it('passes ApiException bodies through', () => {
    expect(toHttpError(new ApiException(422, 'insufficient funds'))).toEqual({
      httpStatus: 422,
      body: { status: 'rejected', reason: 'insufficient funds' },
    });
  });

  it('maps an idempotency conflict to 409', () => {
    expect(toHttpError(new IdempotencyConflictError())).toEqual({
      httpStatus: 409,
      body: { status: 'rejected', reason: 'idempotency key reused with different parameters' },
    });
  });

  it('wraps other Nest HTTP exceptions (malformed JSON, unknown route)', () => {
    expect(toHttpError(new BadRequestException('Unexpected token } in JSON'))).toEqual({
      httpStatus: 400,
      body: { status: 'rejected', reason: 'Unexpected token } in JSON' },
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
    });
  });

  it.each(['40P01', '40001', '55P03', '57014', 'ECONNREFUSED'])('maps %s to 503', (code) => {
    expect(toHttpError(pgError(code))).toEqual({
      httpStatus: 503,
      body: { status: 'error', reason: 'service temporarily unavailable, retry later' },
      code,
    });
  });

  it('maps the balance CHECK violation to 500', () => {
    expect(toHttpError(pgError('23514'))).toEqual({
      httpStatus: 500,
      body: { status: 'error', reason: 'internal error' },
      code: '23514',
    });
  });

  it.each([pgError('42501'), new Error('boom'), 'a string'])('maps unknown %p to 500', (error) => {
    expect(toHttpError(error)).toMatchObject({
      httpStatus: 500,
      body: { status: 'error', reason: 'internal error' },
    });
  });
});
