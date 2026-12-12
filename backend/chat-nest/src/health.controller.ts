import { Controller, Get, Header, HttpException } from '@nestjs/common';
import { InfraService } from './infra.service';
import { registry } from './metrics';

@Controller()
export class HealthController {
  constructor(private readonly infra: InfraService) {}

  @Get('healthz')
  health() {
    if (this.infra.nc?.isClosed()) throw new HttpException('nats disconnected', 503);
    return 'ok';
  }

  @Get('metrics')
  @Header('Content-Type', registry.contentType)
  metrics() {
    return registry.metrics();
  }
}
