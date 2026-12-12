'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api-client';

export function SubscribeButton({ channelId, loggedIn, own }: { channelId: string; loggedIn: boolean; own: boolean }) {
  const [subscribed, setSubscribed] = useState<boolean | null>(null);

  useEffect(() => {
    if (!loggedIn || own) return;
    api<{ subscribed: boolean }>(`/api/channels/${channelId}/subscription`).then((r) => setSubscribed(r.subscribed)).catch(() => {});
  }, [channelId, loggedIn, own]);

  if (own) return null;
  if (!loggedIn) return <a className="btn" href="/login">구독</a>;
  const toggle = async () => {
    const next = !subscribed;
    setSubscribed(next);
    try {
      await api(`/api/channels/${channelId}/subscription`, { method: next ? 'PUT' : 'DELETE' });
    } catch {
      setSubscribed(!next);
    }
  };
  return (
    <button className={subscribed ? 'btn secondary' : 'btn'} onClick={toggle} disabled={subscribed === null}>
      {subscribed ? '구독 중' : '구독'}
    </button>
  );
}
