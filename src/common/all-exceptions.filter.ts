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

/** Every error: one response shape, one log line. 4xx → warn, 5xx → error with stack. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('HTTP');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const { httpStatus, body, code } = toHttpError(exception);

    const key = idempotencyKeyOf(request);
    // JSON.stringify keeps client-supplied text on one log line.
    const line =
      `${request.method} ${request.originalUrl} -> ${String(httpStatus)} ${body.reason}` +
      (key === undefined ? '' : ` idempotency_key=${JSON.stringify(key.slice(0, 200))}`) +
      (code === undefined ? '' : ` code=${code}`);

    if (httpStatus >= 500) {
      this.logger.error(line, exception instanceof Error ? exception.stack : String(exception));
    } else {
      this.logger.warn(line);
    }
    response.status(httpStatus).json(body);
  }
}
