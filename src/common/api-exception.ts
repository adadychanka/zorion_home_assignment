import { HttpException } from '@nestjs/common';

/** The only error shape clients see, for every non-2xx response. */
export interface ErrorBody {
  status: 'rejected' | 'error';
  reason: string;
}

export function errorBody(httpStatus: number, reason: string): ErrorBody {
  return { status: httpStatus >= 500 ? 'error' : 'rejected', reason };
}

export class ApiException extends HttpException {
  constructor(httpStatus: number, reason: string) {
    super(errorBody(httpStatus, reason), httpStatus);
  }
}
