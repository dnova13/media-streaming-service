import { Injectable, PipeTransform } from '@nestjs/common';
import { z, type ZodType } from 'zod';
import { ApiException } from './errors';

/** 요청 본문이나 쿼리를 스키마로 검사하고 기본값을 채운다: @Body(new Validate(schema)) */
@Injectable()
export class Validate<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value ?? {});
    if (result.success) return result.data;
    throw ApiException.badRequest(result.error.issues.map((i) => `${i.path.join('.') || '요청'}: ${i.message}`).join(', '));
  }
}

/** 쿼리의 정수. 범위를 벗어나면 가까운 값으로 맞춘다 */
export const intParam = (fallback: number, min: number, max: number) =>
  z.coerce
    .number({ message: '숫자여야 합니다' })
    .int('정수여야 합니다')
    .default(fallback)
    .transform((n) => Math.min(max, Math.max(min, n)));

/** 숫자 ID (경로, 커서) */
export const idParam = z
  .string()
  .regex(/^\d{1,15}$/, '숫자 ID여야 합니다')
  .transform(Number);

export const longId = new Validate(idParam);
