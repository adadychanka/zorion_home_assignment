import { Logger, type ArgumentsHost } from '@nestjs/common';
import { ZodValidationException } from 'nestjs-zod';
import { z } from 'zod';
import { AllExceptionsFilter } from './all-exceptions.filter';

function httpHost(body: unknown): ArgumentsHost {
  const request = { method: 'POST', originalUrl: '/api/v1/transfers', body, params: {} };
  const response = { status: () => response, json: () => response };
  return {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
  } as unknown as ArgumentsHost;
}

describe('AllExceptionsFilter', () => {
  it('keeps client-supplied text in the reason on one log line', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const forged = 'x\n[Nest] 1 - LOG transfer completed';
    const result = z.strictObject({}).safeParse({ [forged]: 1 });
    if (result.success) throw new Error('expected failure');

    new AllExceptionsFilter().catch(new ZodValidationException(result.error), httpHost({}));

    const line = String(warn.mock.calls[0]?.[0]);
    expect(line).toContain('transfer completed');
    expect(line).not.toContain('\n');
    warn.mockRestore();
  });

  it('logs a temporary database failure as a warning without a stack', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    new AllExceptionsFilter().catch(
      Object.assign(new Error('lock'), { code: '55P03' }),
      httpHost({}),
    );

    expect(error).not.toHaveBeenCalled();
    expect(String(warn.mock.calls[0]?.[0])).toContain('-> 503');
    expect(String(warn.mock.calls[0]?.[0])).toContain('code=55P03');
    expect(warn.mock.calls[0]).toHaveLength(1);
    warn.mockRestore();
    error.mockRestore();
  });

  it('logs an unexpected error with its stack', () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    new AllExceptionsFilter().catch(new Error('boom'), httpHost({}));
    expect(String(error.mock.calls[0]?.[1])).toContain('Error: boom');
    error.mockRestore();
  });

  it('appends the bug note for a CHECK violation', () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    new AllExceptionsFilter().catch(
      Object.assign(new Error('violates check'), {
        code: '23514',
        constraint: 'accounts_balance_non_negative',
      }),
      httpHost({}),
    );
    expect(String(error.mock.calls[0]?.[0])).toContain(
      'note="CHECK constraint accounts_balance_non_negative violated (bug)"',
    );
    error.mockRestore();
  });
});
