'use client';

import { useEffect, useState } from 'react';
import { Player } from './Player';

function viewerId(): string {
  let id = localStorage.getItem('mss_viewer');
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem('mss_viewer', id);
  }
  return id;
}

/** 라이브 플레이어 + 20초마다 시청자 하트비트 */
export function LivePlayer({ channelId, src, initialViewers }: { channelId: string; src: string; initialViewers: number }) {
  const [viewers, setViewers] = useState(initialViewers);
  useEffect(() => {
    const beat = () =>
      fetch(`/api/lives/${channelId}/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ viewerId: viewerId() }),
      })
        .then((r) => r.json())
        .then((r) => setViewers(r.viewers))
        .catch(() => {});
    beat();
    const t = setInterval(beat, 20_000);
    return () => clearInterval(t);
  }, [channelId]);
  return (
    <>
      <Player src={src} live />
      <div className="muted">시청자 {viewers}명</div>
    </>
  );
}
