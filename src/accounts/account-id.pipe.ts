import { BadRequestException, Injectable, type PipeTransform } from '@nestjs/common';

// Account ids are arbitrary non-empty strings (the task fixes no format). A string containing
// NUL is an invalid value, not a missing account: Postgres `text` cannot store it and rejects
// the query (22021), which would surface as a 500. Same rule as for ids in request bodies.
const NUL_CHAR = '\u0000';

@Injectable()
export class AccountIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (value.includes(NUL_CHAR)) {
      throw new BadRequestException('invalid account id');
    }
    return value;
  }
}
