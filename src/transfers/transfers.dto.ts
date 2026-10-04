import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { idSchema } from '../common/schemas';
import type { TransferRecord } from './transfers.repository';

const POSITIVE_INTEGER = 'must be a positive integer';

export const createTransferSchema = z.strictObject({
  idempotency_key: idSchema,
  from_account_id: idSchema,
  to_account_id: idSchema,
  // Safe integers only: balances are int8 parsed into JS numbers.
  amount: z
    .number({ error: POSITIVE_INTEGER })
    .int({ error: POSITIVE_INTEGER })
    .positive({ error: POSITIVE_INTEGER })
    .max(Number.MAX_SAFE_INTEGER, { error: POSITIVE_INTEGER }),
});

export class CreateTransferDto extends createZodDto(createTransferSchema) {}
export class TransferKeyParamsDto extends createZodDto(
  z.strictObject({ idempotency_key: idSchema }),
) {}

export interface CompletedTransferResponse {
  transfer_id: string;
  status: 'completed';
  from_account_id: string;
  to_account_id: string;
  amount: number;
}

export interface TransferView {
  transfer_id: string;
  idempotency_key: string;
  from_account_id: string;
  to_account_id: string;
  amount: number;
  status: 'completed' | 'rejected';
  reason?: string;
  created_at: string;
}

export function toTransferView(record: TransferRecord): TransferView {
  return {
    transfer_id: record.id,
    idempotency_key: record.idempotency_key,
    from_account_id: record.from_account_id,
    to_account_id: record.to_account_id,
    amount: record.amount,
    status: record.status,
    ...(record.reason === null ? {} : { reason: record.reason }),
    created_at: record.created_at.toISOString(),
  };
}
