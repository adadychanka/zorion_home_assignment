import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { AccountIdPipe } from './account-id.pipe';
import { AccountsRepository } from './accounts.repository';

export interface AccountResponse {
  account_id: string;
  balance: number;
}

@Controller('accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsRepository) {}

  @Get(':id')
  async getAccount(@Param('id', AccountIdPipe) id: string): Promise<AccountResponse> {
    const account = await this.accounts.findById(id);
    if (!account) {
      throw new NotFoundException('account not found');
    }
    return { account_id: account.id, balance: account.balance };
  }
}
