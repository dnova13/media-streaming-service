import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { measureRequests } from './common/ops';
import { config } from './config';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.disable('x-powered-by');
  app.useBodyParser('json', { limit: '1mb' });
  app.use(measureRequests);
  app.enableShutdownHooks();
  await app.listen(config.port);
  new Logger('main').log(`api-nest 시작 port=${config.port}`);
}

bootstrap().catch((e) => {
  new Logger('main').error('시작 실패', e.stack);
  process.exit(1);
});
