import { Controller, Get, Header, HttpException } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { collectDefaultMetrics, Histogram, register } from 'prom-client';
import { Db } from '../db/db.service';
import { Messaging } from '../messaging/messaging';
import { Valkey } from './valkey';

collectDefaultMetrics();

// 이름과 라벨을 Spring 버전(Micrometer)과 맞춘다
const requests = new Histogram({ name: 'http_server_requests_seconds', help: 'HTTP 요청 처리 시간', labelNames: ['method', 'uri', 'status'] });

export function measureRequests(req: Request, res: Response, next: NextFunction) {
  const end = requests.startTimer({ method: req.method });
  res.once('finish', () => end({ uri: (req.route as { path?: string } | undefined)?.path ?? 'UNKNOWN', status: res.statusCode }));
  next();
}

/** 상태 확인과 지표 (Nginx가 외부에서 막는다). 경로는 Spring Actuator와 같다 */
@Controller('actuator')
export class OpsController {
  constructor(
    private readonly db: Db,
    private readonly valkey: Valkey,
    private readonly messaging: Messaging,
  ) {}

  @Get('health')
  async health() {
    const up = !this.messaging.nc.isClosed() && (await Promise.all([this.db.one('SELECT 1'), this.valkey.ping()]).then(() => true, () => false));
    if (!up) throw new HttpException({ status: 'DOWN' }, 503);
    return { status: 'UP' };
  }

  @Get('prometheus')
  @Header('Content-Type', register.contentType)
  metrics() {
    return register.metrics();
  }
}
