import { Injectable, NotFoundException, type PipeTransform } from '@nestjs/common';

// Account ids are short ASCII tokens. Anything else cannot exist, so it is a 404 —
// and never reaches Postgres, which rejects e.g. NUL bytes with an error (a 500).
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;

@Injectable()
export class AccountIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!ACCOUNT_ID.test(value)) {
      throw new NotFoundException('account not found');
    }
    return value;
  }
}
