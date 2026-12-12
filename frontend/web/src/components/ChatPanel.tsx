'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api-client';
import { ChatClient, type ChatMessage } from '@/lib/chat-client';

const MAX_MESSAGES = 300;

export function ChatPanel({ room, loggedIn }: { room: string; loggedIn: boolean }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [status, setStatus] = useState<'connecting' | 'open' | 'closed'>('connecting');
  const [notice, setNotice] = useState('');
  const [text, setText] = useState('');
  const client = useRef<ChatClient | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    // 입장 직후 최근 채팅을 먼저 보여준다
    api<ChatMessage[]>(`/api/chat/${room}/recent`).then(setMessages).catch(() => {});
    const getToken = async () =>
      loggedIn ? (await api<{ token: string }>('/api/auth/chat-token', { method: 'POST' })).token : null;
    const c = new ChatClient(room, getToken, {
      onStatus: setStatus,
      onMessages: (msgs) =>
        setMessages((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          return [...prev, ...msgs.filter((m) => !seen.has(m.id))].slice(-MAX_MESSAGES);
        }),
      onSystem: (s) => {
        if (s.code === 'CLEAR') setMessages([]);
        if (s.code === 'DELETE') setMessages((prev) => prev.filter((m) => m.id !== s.messageId));
        if (s.code === 'BAN') setMessages((prev) => prev.filter((m) => m.userId !== s.userId));
        if (s.code === 'SLOW_MODE') setNotice(s.seconds ? `슬로우 모드: ${s.seconds}초` : '슬로우 모드 해제');
      },
      onError: (_code, message) => setNotice(message),
    });
    client.current = c;
    c.connect();
    return () => c.close();
  }, [room, loggedIn]);

  useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const send = (e: React.FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    client.current?.sendChat(t);
    setText('');
  };

  return (
    <aside className="chat">
      <div className="chat-head">
        채팅 <span className={`dot ${status}`} />
      </div>
      <div
        className="chat-list"
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {messages.map((m) => (
          <div key={m.id} className="chat-msg">
            <strong>{m.name}</strong> {m.text}
          </div>
        ))}
      </div>
      {notice && <div className="chat-notice">{notice}</div>}
      {loggedIn ? (
        <form onSubmit={send} className="row">
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={300} placeholder="채팅 입력" />
          <button className="btn">전송</button>
        </form>
      ) : (
        <p className="muted chat-guest">
          <a href="/login">로그인</a>하면 채팅에 참여할 수 있습니다.
        </p>
      )}
    </aside>
  );
}
