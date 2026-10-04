import { z } from 'zod';

const NON_EMPTY = 'must be a non-empty string';
export const ID_MAX_LENGTH = 255;

/**
 * Ids and idempotency keys: any non-empty string (the task fixes no format).
 * - Max 255 characters: the UNIQUE btree index on transfers.idempotency_key rejects entries
 *   over ~2704 bytes (54000 → 500). 255 characters is at most 1020 bytes in UTF-8.
 * - NUL is rejected because Postgres text cannot store it (22021 would surface as a 500).
 */
export const idSchema = z
  .string({ error: NON_EMPTY })
  .min(1, { error: NON_EMPTY })
  .max(ID_MAX_LENGTH, { error: `must be at most ${ID_MAX_LENGTH} characters` })
  .refine((value) => !value.includes('\u0000'), { error: 'must not contain NUL characters' });
