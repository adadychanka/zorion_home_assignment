import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiException } from '../common/api-exception';
import {
  CreateTransferDto,
  TransferKeyParamsDto,
  toTransferView,
  type CompletedTransferResponse,
  type TransferView,
} from './transfers.dto';
import { TransfersService } from './transfers.service';

@Controller('transfers')
export class TransfersController {
  constructor(private readonly transfers: TransfersService) {}

  @Post()
  @HttpCode(HttpStatus.OK) // the spec answers 200, Nest defaults POST to 201
  async create(@Body() dto: CreateTransferDto): Promise<CompletedTransferResponse> {
    const record = await this.transfers.transfer(dto);
    if (record.status === 'rejected') {
      throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, record.reason ?? 'rejected');
    }
    return {
      transfer_id: record.id,
      status: 'completed',
      from_account_id: record.from_account_id,
      to_account_id: record.to_account_id,
      amount: record.amount,
    };
  }

  @Get(':idempotency_key')
  async findByKey(@Param() params: TransferKeyParamsDto): Promise<TransferView> {
    const record = await this.transfers.findByKey(params.idempotency_key);
    if (!record) {
      throw new ApiException(HttpStatus.NOT_FOUND, 'transfer not found');
    }
    return toTransferView(record);
  }
}
