import { HttpException } from '@nestjs/common';
import { ZodValidationException } from 'nestjs-zod';
import {
  errorCode,
  isRetryableTransactionError,
  isTemporaryDatabaseFailure,
  PG,
} from '../db/db-errors';
import { errorBody, type ErrorBody } from './api-exception';
import { IdempotencyConflictError } from './domain-errors';

export interface HttpError {
  httpStatus: number;
  body: ErrorBody;
  /** SQLSTATE or Node/driver error code. Logged, never sent to the client. */
  code?: string;
}

interface Issue {
  path: readonly PropertyKey[];
  message: string;
}

function hasIssues(error: unknown): error is { issues: Issue[] } {
  return (
    typeof error === 'object' && error !== null && 'issues' in error && Array.isArray(error.issues)
  );
}

/** "amount: must be a positive integer; to_account_id: must be a non-empty string" */
export function formatIssues(error: unknown): string {
  if (!hasIssues(error) || error.issues.length === 0) return 'invalid request';
  return error.issues
    .map((issue) =>
      issue.path.length > 0
        ? `${issue.path.map(String).join('.')}: ${issue.message}`
        : issue.message,
    )
    .join('; ');
}

/**
 * Express body-parser errors (http-errors): 413 body too large, 415 unsupported charset,
 * 400 request aborted. Nest turns only SyntaxError/URIError into an HttpException; the rest
 * would fall through to 500. `expose: true` marks the message as safe for the client.
 */
function isClientHttpError(error: unknown): error is Error & { status: number } {
  return (
    error instanceof Error &&
    'expose' in error &&
    error.expose === true &&
    'status' in error &&
    typeof error.status === 'number' &&
    error.status >= 400 &&
    error.status < 500
  );
}

function isErrorBody(value: unknown): value is ErrorBody {
  return (
    typeof value === 'object' &&
    value !== null &&
    'status' in value &&
    'reason' in value &&
    typeof value.reason === 'string'
  );
}

/** The single place where any thrown value becomes an HTTP status + body. */
export function toHttpError(error: unknown): HttpError {
  if (error instanceof ZodValidationException) {
    return { httpStatus: 400, body: errorBody(400, formatIssues(error.getZodError())) };
  }
  if (error instanceof IdempotencyConflictError) {
    return { httpStatus: 409, body: errorBody(409, error.message) };
  }
  if (error instanceof HttpException) {
    const httpStatus = error.getStatus();
    const response = error.getResponse();
    return {
      httpStatus,
      body: isErrorBody(response) ? response : errorBody(httpStatus, error.message),
    };
  }
  if (isClientHttpError(error)) {
    return { httpStatus: error.status, body: errorBody(error.status, error.message) };
  }

  const code = errorCode(error);
  if (isRetryableTransactionError(error) || isTemporaryDatabaseFailure(error)) {
    return {
      httpStatus: 503,
      body: errorBody(503, 'service temporarily unavailable, retry later'),
      code,
    };
  }
  if (code === PG.CHECK_VIOLATION) {
    // A transfer reached the balance CHECK: the in-code funds check has a bug.
    return { httpStatus: 500, body: errorBody(500, 'internal error'), code };
  }
  return { httpStatus: 500, body: errorBody(500, 'internal error'), code };
}
