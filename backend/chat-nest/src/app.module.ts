import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { ChatGateway } from './chat.gateway';
import { HealthController } from './health.controller';
import { InfraService } from './infra.service';

@Module({
  controllers: [HealthController],
  providers: [AuthService, InfraService, ChatGateway],
})
export class AppModule {}
