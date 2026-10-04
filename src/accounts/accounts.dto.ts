import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { idSchema } from '../common/schemas';

export class AccountParamsDto extends createZodDto(z.strictObject({ id: idSchema })) {}
