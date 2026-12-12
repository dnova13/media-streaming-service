'use client';

/** contracts/chat-protocol v1 클라이언트. chat-go / chat-nest 어느 쪽이든 같은 코드로 붙는다. */
export interface ChatMessage { id: string; room: string; userId: string; name: string; text: string; ts: number }
export interface SystemData { code: 'BAN' | 'UNBAN' | 'SLOW_MODE' | 'CLEAR' | 'DELETE'; userId?: string; seconds?: number; messageId?: string }

type Handlers = {
  onReady?: (info: { guest: boolean; userId?: string; name?: string }) => void;
  onMessages?: (msgs: ChatMessage[]) => void;
  onSystem?: (s: SystemData) => void;
  onError?: (code: string, message: string) => void;
  onStatus?: (status: 'connecting' | 'open' | 'closed') => void;
};

export function chatUrl(): string {
  const configured = process.env.NEXT_PUBLIC_CHAT_WS_URL;
  if (configured) return configured;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws`;
}

export class ChatClient {
  private ws?: WebSocket;
  private seq = 0;
  private ping?: ReturnType<typeof setInterval>;
  private retry = 0;
  private closed = false;

  constructor(private room: string, private getToken: () => Promise<string | null>, private h: Handlers) {}

  connect() {
    this.closed = false;
    this.h.onStatus?.('connecting');
    const ws = new WebSocket(chatUrl());
    this.ws = ws;
    ws.onopen = async () => {
      const token = await this.getToken().catch(() => null);
      this.send('auth', undefined, token ? { token } : {});
    };
    ws.onmessage = (e) => this.onFrame(String(e.data));
    ws.onclose = () => {
      clearInterval(this.ping);
      this.h.onStatus?.('closed');
      if (this.closed) return;
      // 재연결: 지수 백오프 + 지터
      const delay = Math.min(30_000, 1000 * 2 ** this.retry++) * (0.5 + Math.random());
      setTimeout(() => this.connect(), delay);
    };
  }

  close() {
    this.closed = true;
    clearInterval(this.ping);
    this.ws?.close();
  }

  sendChat(text: string) {
    this.send('chat.send', this.room, { text });
  }

  private onFrame(raw: string) {
    let env: { type: string; room?: string; data?: any };
    try {
      env = JSON.parse(raw);
    } catch {
      return;
    }
    switch (env.type) {
      case 'auth.ok':
        this.retry = 0;
        this.h.onReady?.(env.data);
        this.send('room.join', this.room);
        this.ping = setInterval(() => this.send('ping'), 25_000);
        break;
      case 'room.joined':
        this.h.onStatus?.('open');
        break;
      case 'chat.batch':
        this.h.onMessages?.(env.data?.messages ?? []);
        break;
      case 'chat.system':
        this.h.onSystem?.(env.data);
        break;
      case 'error':
        this.h.onError?.(env.data?.code, env.data?.message);
        break;
    }
  }

  private send(type: string, room?: string, data?: unknown) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ v: 1, type, id: String(++this.seq), room, data }));
  }
}
