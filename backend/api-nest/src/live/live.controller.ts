import { Body, Controller, Get, HttpException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { ChannelService, roomOf, type Channel } from '../channel/channel';
import { Public, UserId } from '../common/auth';
import { longId, Validate } from '../common/validation';
import { config } from '../config';
import { LiveService, type MediaMtxAuthRequest } from './live.service';

const heartbeatSchema = z.object({ viewerId: z.string().min(1, '비워 둘 수 없습니다') });
const updateSchema = z.object({ title: z.string() });

const toStudio = (c: Channel) => ({ ingestUrl: config.live.ingestUrl, streamKey: c.streamKey, title: c.liveTitle, isLive: c.isLive, room: roomOf(c) });

@Controller('api')
export class LiveController {
  constructor(
    private readonly service: LiveService,
    private readonly channels: ChannelService,
  ) {}

  @Get('lives')
  lives() {
    return this.service.liveChannels();
  }

  @Get('channels/:handle/live')
  live(@Param('handle') handle: string) {
    return this.service.byHandle(handle);
  }

  @Public()
  @Post('lives/:channelId/heartbeat')
  async heartbeat(@Param('channelId', longId) channelId: number, @Body(new Validate(heartbeatSchema)) req: z.infer<typeof heartbeatSchema>) {
    return { viewers: await this.service.heartbeat(channelId, req.viewerId) };
  }

  @Get('studio/live')
  async studio(@UserId() userId: number) {
    return toStudio(await this.channels.byOwner(userId));
  }

  @Post('studio/live/key')
  async rotate(@UserId() userId: number) {
    return toStudio(await this.service.rotateKey(userId));
  }

  @Patch('studio/live')
  async update(@UserId() userId: number, @Body(new Validate(updateSchema)) req: z.infer<typeof updateSchema>) {
    return toStudio(await this.service.updateTitle(userId, req.title));
  }
}

/** MediaMTX → api 내부 요청 (인증, 방송 시작/종료 훅) */
@Controller('internal/live')
export class LiveInternalController {
  constructor(private readonly service: LiveService) {}

  @Post('auth')
  async auth(@Body() req: MediaMtxAuthRequest): Promise<void> {
    if (!(await this.service.authorize(req ?? {}))) throw new HttpException('', 401);
  }

  @Post('ready')
  ready(@Query('path') path: string) {
    return this.service.onReady(path);
  }

  @Post('not-ready')
  notReady(@Query('path') path: string) {
    return this.service.onNotReady(path);
  }
}
