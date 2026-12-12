import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { AuthController, AuthService } from './auth/auth';
import { ChannelController, ChannelService } from './channel/channel';
import { ChatAdminService, ChatController } from './chat/chat';
import { CommentController, CommentService } from './comment/comment';
import { AuthGuard } from './common/auth';
import { ErrorFilter } from './common/errors';
import { JsonInterceptor } from './common/json.interceptor';
import { OpsController } from './common/ops';
import { TokenService } from './common/token.service';
import { Valkey } from './common/valkey';
import { Db } from './db/db.service';
import { LiveController, LiveInternalController } from './live/live.controller';
import { LiveService } from './live/live.service';
import { Messaging } from './messaging/messaging';
import { OutboxRelay } from './outbox/outbox';
import { SearchController, SearchIndexer } from './search/search';
import { MeilisearchEngine, SearchEngine } from './search/search-engine';
import { Analytics, StatsController, ViewCounter } from './stats/stats';
import { createObjectStorage, ObjectStorage } from './storage/object-storage';
import { TusHookController, TusHookService } from './upload/tus-hooks';
import { TusdClient } from './upload/tusd.client';
import { UploadCleanupJob } from './upload/upload-cleanup.job';
import { VideoQueryService } from './video/video-query.service';
import { VideoController } from './video/video.controller';
import { VideoService } from './video/video.service';

@Module({
  imports: [ScheduleModule.forRoot()],
  controllers: [
    AuthController,
    ChannelController,
    StatsController, // videos/trending 이 videos/:id 보다 먼저 걸리도록 VideoController 앞에 둔다
    VideoController,
    CommentController,
    LiveController,
    LiveInternalController,
    ChatController,
    SearchController,
    TusHookController,
    OpsController,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: ErrorFilter },
    { provide: APP_INTERCEPTOR, useClass: JsonInterceptor },
    { provide: ObjectStorage, useFactory: createObjectStorage },
    { provide: SearchEngine, useClass: MeilisearchEngine },
    Db,
    Valkey,
    Messaging,
    TokenService,
    OutboxRelay,
    AuthService,
    ChannelService,
    VideoService,
    VideoQueryService,
    CommentService,
    LiveService,
    ChatAdminService,
    SearchIndexer,
    ViewCounter,
    Analytics,
    TusHookService,
    TusdClient,
    UploadCleanupJob,
  ],
})
export class AppModule {}
