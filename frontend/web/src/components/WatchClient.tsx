'use client';

import { useCallback } from 'react';
import { Player } from './Player';

/** 재생이 시작되면 조회수를 한 번 올린다 */
export function WatchPlayer({ videoId, src, poster }: { videoId: string; src: string; poster?: string }) {
  const onPlay = useCallback(() => {
    void fetch(`/api/videos/${videoId}/views`, { method: 'POST' });
  }, [videoId]);
  return <Player src={src} poster={poster} onPlay={onPlay} />;
}
