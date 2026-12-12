'use client';

import Hls from 'hls.js';
import { useEffect, useRef } from 'react';

/** HLS 플레이어. Safari는 기본 HLS, 그 외는 hls.js */
export function Player({ src, live = false, poster, onPlay }: { src: string; live?: boolean; poster?: string; onPlay?: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (Hls.isSupported()) {
      const hls = new Hls(
        live
          ? { lowLatencyMode: false, liveSyncDurationCount: 3, liveMaxLatencyDurationCount: 6, backBufferLength: 30 }
          : { backBufferLength: 60 },
      );
      hls.loadSource(src);
      hls.attachMedia(video);
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
        else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
        else hls.destroy();
      });
      return () => hls.destroy();
    }
    if (video.canPlayType('application/vnd.apple.mpegurl')) video.src = src;
  }, [src, live]);

  useEffect(() => {
    const video = ref.current;
    if (!video || !onPlay) return;
    let fired = false;
    const handler = () => {
      if (fired) return;
      fired = true;
      onPlay();
    };
    video.addEventListener('playing', handler);
    return () => video.removeEventListener('playing', handler);
  }, [onPlay]);

  return <video ref={ref} className="player" controls playsInline autoPlay={live} muted={live} poster={poster} />;
}
