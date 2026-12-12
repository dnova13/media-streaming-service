'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api-client';
import { timeAgo } from '@/lib/format';
import type { Comment } from '@/lib/types';

export function Comments({ videoId, userId }: { videoId: string; userId: string | null }) {
  const [items, setItems] = useState<Comment[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(
    async (from: string | null) => {
      const page = await api<{ items: Comment[]; nextCursor: string | null }>(
        `/api/videos/${videoId}/comments${from ? `?cursor=${from}` : ''}`,
      );
      setItems((prev) => (from ? [...prev, ...page.items] : page.items));
      setCursor(page.nextCursor);
    },
    [videoId],
  );

  useEffect(() => {
    void load(null).catch(() => {});
  }, [load]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    try {
      const c = await api<Comment>(`/api/videos/${videoId}/comments`, { method: 'POST', json: { text } });
      setItems((prev) => [c, ...prev]);
      setText('');
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const remove = async (id: string) => {
    await api(`/api/comments/${id}`, { method: 'DELETE' });
    setItems((prev) => prev.filter((c) => c.id !== id));
  };

  return (
    <section className="comments">
      <h3>댓글</h3>
      {userId ? (
        <form onSubmit={submit} className="row">
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="댓글 추가..." maxLength={1000} />
          <button className="btn">등록</button>
        </form>
      ) : (
        <p className="muted">
          <a href="/login">로그인</a>하고 댓글을 남겨 보세요.
        </p>
      )}
      {error && <p className="error">{error}</p>}
      <ul className="list">
        {items.map((c) => (
          <li key={c.id}>
            <strong>{c.authorName}</strong> <span className="muted">{timeAgo(c.createdAt)}</span>
            {c.userId === userId && (
              <button className="link" onClick={() => remove(c.id)}>
                삭제
              </button>
            )}
            <div>{c.text}</div>
          </li>
        ))}
      </ul>
      {cursor && (
        <button className="btn secondary" onClick={() => load(cursor)}>
          더 보기
        </button>
      )}
    </section>
  );
}
