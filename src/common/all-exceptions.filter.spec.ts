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
});
