import { Controller, Get, HttpStatus, Param } from '@nestjs/common';
import { ApiException } from '../common/api-exception';
import { AccountParamsDto } from './accounts.dto';
import { AccountsRepository } from './accounts.repository';

export interface AccountResponse {
  account_id: string;
  balance: number;
}

@Controller('accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsRepository) {}

  @Get(':id')
  async getAccount(@Param() params: AccountParamsDto): Promise<AccountResponse> {
    const account = await this.accounts.findById(params.id);
    if (!account) {
      throw new ApiException(HttpStatus.NOT_FOUND, 'account not found');
    }
    return { account_id: account.id, balance: account.balance };
  }
}
