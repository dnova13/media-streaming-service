import { Counter, Gauge, Registry, collectDefaultMetrics } from 'prom-client';

export const registry = new Registry();
collectDefaultMetrics({ register: registry });

export const metrics = {
  connections: new Gauge({ name: 'chat_connections', help: '현재 WebSocket 연결 수', registers: [registry] }),
  rooms: new Gauge({ name: 'chat_rooms', help: '이 서버에 구독 중인 방 수', registers: [registry] }),
  sent: new Counter({ name: 'chat_messages_sent_total', help: '사용자가 보낸 메시지 수', registers: [registry] }),
  delivered: new Counter({ name: 'chat_batches_delivered_total', help: '연결에 전달한 배치 수', registers: [registry] }),
};
