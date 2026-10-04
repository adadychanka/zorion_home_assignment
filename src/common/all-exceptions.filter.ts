import { Catch, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { toHttpError } from './http-error';

function idempotencyKeyOf(request: Request): string | undefined {
  const body: unknown = request.body;
  if (typeof body === 'object' && body !== null && 'idempotency_key' in body) {
    return typeof body.idempotency_key === 'string' ? body.idempotency_key : undefined;
  }
  const fromPath: unknown = request.params.idempotency_key;
  return typeof fromPath === 'string' ? fromPath : undefined;
}

/**
 * Every error: one response shape, one log line. Expected failures (4xx, 503) → warn
 * without a stack; anything that needs attention (500) → error with the stack.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('HTTP');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const { httpStatus, body, code, severity, note } = toHttpError(exception);

    const key = idempotencyKeyOf(request);
    // JSON.stringify keeps client-supplied text (the key, unknown field names echoed in the
    // reason) on one log line; slice bounds what a 100 KB body can put into the log.
    const line =
      `${request.method} ${request.originalUrl} -> ${String(httpStatus)} ${JSON.stringify(body.reason.slice(0, 500))}` +
      (key === undefined ? '' : ` idempotency_key=${JSON.stringify(key.slice(0, 200))}`) +
      (code === undefined ? '' : ` code=${code}`) +
      (note === undefined ? '' : ` note=${JSON.stringify(note)}`);

    if (severity === 'error') {
      this.logger.error(line, exception instanceof Error ? exception.stack : String(exception));
    } else {
      this.logger.warn(line);
    }
    response.status(httpStatus).json(body);
  }
}
