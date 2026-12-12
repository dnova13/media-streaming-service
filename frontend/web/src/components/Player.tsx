'use client';

import Hls from 'hls.js';
import { useEffect, useRef, useState } from 'react';
import { QualityMenu, type QualityLevel } from './QualityMenu';

const AUTO = -1;
const QUALITY_KEY = 'mss.quality'; // 사용자가 고른 화질(세로 해상도). 없으면 자동

function savedHeight(): number | null {
  try {
    return Number(localStorage.getItem(QUALITY_KEY)) || null;
  } catch {
    return null;
  }
}

function saveHeight(height: number | null) {
  try {
    if (height) localStorage.setItem(QUALITY_KEY, String(height));
    else localStorage.removeItem(QUALITY_KEY);
  } catch {
    // 저장할 수 없어도 이번 재생에는 적용된다
  }
}

/** 저장된 화질이 이 영상에 없으면 그보다 낮은 것 중 가장 높은 화질, 그것도 없으면 가장 낮은 화질 */
function pickLevel(levels: QualityLevel[], height: number): number {
  const asc = [...levels].sort((a, b) => a.height - b.height);
  return (asc.filter((l) => l.height <= height).at(-1) ?? asc[0])?.index ?? AUTO;
}

/** VOD와 라이브가 함께 쓰는 HLS 플레이어. 화질 선택은 hls.js를 쓰는 브라우저에서만 된다 (그 외 Safari는 기본 HLS, 자동 화질) */
export function Player({ src, live = false, poster, onPlay }: { src: string; live?: boolean; poster?: string; onPlay?: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [levels, setLevels] = useState<QualityLevel[]>([]);
  const [selected, setSelected] = useState(AUTO);
  const [playing, setPlaying] = useState(AUTO); // 지금 화면에 나오는 화질

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (Hls.isSupported()) {
      const hls = new Hls(
        live
          ? { lowLatencyMode: false, liveSyncDurationCount: 3, liveMaxLatencyDurationCount: 6, backBufferLength: 30 }
          : { backBufferLength: 60 },
      );
      hlsRef.current = hls;
      const toLevels = () => hls.levels.map((l, index) => ({ index, height: l.height }));
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        const list = toLevels();
        const height = savedHeight();
        const level = height ? pickLevel(list, height) : AUTO;
        hls.loadLevel = level; // 첫 조각부터 고른 화질로 받는다
        setLevels(list);
        setSelected(level);
      });
      hls.on(Hls.Events.LEVELS_UPDATED, () => {
        setLevels(toLevels());
        setSelected(hls.autoLevelEnabled ? AUTO : hls.loadLevel);
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => setPlaying(data.level));
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
        else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
        else hls.destroy();
      });
      hls.loadSource(src);
      hls.attachMedia(video);
      return () => {
        hlsRef.current = null;
        hls.destroy();
        setLevels([]);
        setSelected(AUTO);
        setPlaying(AUTO);
      };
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

  const select = (index: number) => {
    const hls = hlsRef.current;
    if (!hls) return;
    hls.nextLevel = index; // 재생을 멈추지 않고 다음 조각부터 바꾼다 (-1이면 자동)
    setSelected(index);
    saveHeight(levels.find((l) => l.index === index)?.height ?? null);
  };

  // 영상만 전체화면으로 만들면 화질 메뉴가 가려지므로, 메뉴까지 감싼 상자를 전체화면으로 만든다
  const toggleFullscreen = () => {
    const video = ref.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (box.current?.requestFullscreen) void box.current.requestFullscreen().catch(() => {});
    else video?.webkitEnterFullscreen?.(); // iPhone
  };

  return (
    <div ref={box} className="player-box">
      <video ref={ref} className="player" controls controlsList="nofullscreen" playsInline autoPlay={live} muted={live} poster={poster} />
      <div className="player-tools">
        {levels.length > 0 && <QualityMenu levels={levels} selected={selected} playing={playing} onSelect={select} />}
        <button type="button" className="player-tool" onClick={toggleFullscreen}>
          전체화면
        </button>
      </div>
    </div>
  );
}
