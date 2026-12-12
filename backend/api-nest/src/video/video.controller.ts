import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { OptionalUserId, UserId } from '../common/auth';
import { idParam, intParam, Validate } from '../common/validation';
import { VideoQueryService } from './video-query.service';
import { toVideoDto } from './video.model';
import { VideoService } from './video.service';

const visibility = z.enum(['PUBLIC', 'UNLISTED']);
const createSchema = z.object({
  title: z.string().min(1, '비워 둘 수 없습니다').max(100, '100자까지 쓸 수 있습니다'),
  description: z.string().default(''),
  tags: z.array(z.string()).default([]),
  visibility: visibility.default('PUBLIC'),
});
const updateSchema = z.object({
  title: z.string().nullish(),
  description: z.string().nullish(),
  tags: z.array(z.string()).nullish(),
  visibility: visibility.nullish(),
});
const listSchema = z.object({
  sort: z.string().default('latest'),
  cursor: z.string().optional(),
  channelId: idParam.optional(),
  limit: intParam(24, 1, 50),
});
const studioSchema = z.object({ page: intParam(0, 0, 1_000_000), size: intParam(50, 1, 100) });

@Controller('api')
export class VideoController {
  constructor(
    private readonly service: VideoService,
    private readonly query: VideoQueryService,
  ) {}

  @Get('videos')
  list(@Query(new Validate(listSchema)) q: z.infer<typeof listSchema>) {
    if (q.sort === 'popular') return this.query.popular(Math.max(0, Number.parseInt(q.cursor ?? '0', 10) || 0), q.limit);
    return this.query.latest(q.limit, q.cursor, q.channelId);
  }

  @Get('videos/:id')
  detail(@Param('id') id: string, @OptionalUserId() userId: number | null) {
    return this.query.detail(id, userId);
  }

  @Post('videos')
  async create(@UserId() userId: number, @Body(new Validate(createSchema)) req: z.infer<typeof createSchema>) {
    const { video, uploadToken } = await this.service.create(userId, req);
    return { video: toVideoDto(video, null, true), uploadToken: uploadToken.token, uploadTokenExpiresAt: uploadToken.expiresAt };
  }

  @Post('videos/:id/upload-token')
  async uploadToken(@UserId() userId: number, @Param('id') id: string) {
    const { token, expiresAt } = await this.service.reissueUploadToken(userId, id);
    return { uploadToken: token, expiresAt };
  }

  @Patch('videos/:id')
  async update(@UserId() userId: number, @Param('id') id: string, @Body(new Validate(updateSchema)) req: z.infer<typeof updateSchema>) {
    return toVideoDto(await this.service.update(userId, id, req), null, true);
  }

  @Delete('videos/:id')
  delete(@UserId() userId: number, @Param('id') id: string) {
    return this.service.delete(userId, id);
  }

  @Get('studio/videos')
  studio(@UserId() userId: number, @Query(new Validate(studioSchema)) q: z.infer<typeof studioSchema>) {
    return this.service.studioList(userId, q.page, q.size);
  }
}
