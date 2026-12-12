'use client';

import type Uppy from '@uppy/core';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api-client';
import { UploadDock } from './UploadDock';

const ENDPOINT = process.env.NEXT_PUBLIC_UPLOAD_URL ?? '/upload/';
const CHUNK = 16 * 1024 * 1024;

export interface UploadTask {
  videoId: string;
  title: string;
  file: File;
  state: 'uploading' | 'paused' | 'done' | 'error';
  sent: number;
  total: number;
  error?: string;
}

interface UploadApi {
  task: UploadTask | null;
  /** 업로드가 진행 중이거나 일시정지된 상태. 이때는 다른 업로드를 시작할 수 없다 */
  active: boolean;
  start: (input: { videoId: string; title: string; file: File; token: string }) => void;
  retry: () => Promise<void>;
  pause: () => void;
  resume: () => void;
  /** 전송을 멈추고 화면에서 치운다. 서버에 올라간 부분은 남으므로 나중에 이어 올릴 수 있다 */
  close: () => void;
}

const UploadContext = createContext<UploadApi | null>(null);

export function useUpload(): UploadApi {
  const ctx = useContext(UploadContext);
  if (!ctx) throw new Error('UploadProvider 안에서만 쓸 수 있습니다');
  return ctx;
}

/**
 * 업로드를 사이트 전체에서 유지한다.
 * 루트 레이아웃은 화면을 옮겨도 남아 있으므로, 여기에 둔 업로드는 업로드 화면을 나가도 계속된다.
 * 탭을 닫거나 새로고침하면 끊기므로 그 전에 브라우저 경고를 띄운다.
 */
export function UploadProvider({ children }: { children: React.ReactNode }) {
  const [task, setTask] = useState<UploadTask | null>(null);
  const uppy = useRef<Uppy | null>(null);
  const run = useRef(0); // 지금 업로드의 번호. 이미 치운 업로드가 뒤늦게 보내는 이벤트를 무시하는 데 쓴다

  // Uppy의 destroy()/cancelAll()은 서버에 올라간 부분까지 삭제하므로 쓰지 않고, 전송만 멈춘 뒤 버린다
  const detach = useCallback(() => {
    run.current++;
    uppy.current?.pauseAll();
    uppy.current = null;
  }, []);

  const start = useCallback<UploadApi['start']>(
    ({ videoId, title, file, token }) => {
      detach();
      const id = run.current;
      const update = (patch: Partial<UploadTask>) => {
        if (run.current === id) setTask((t) => t && { ...t, ...patch });
      };
      setTask({ videoId, title, file, state: 'uploading', sent: 0, total: file.size });
      void (async () => {
        try {
          const [{ default: UppyCore }, { default: Tus }] = await Promise.all([import('@uppy/core'), import('@uppy/tus')]);
          if (run.current !== id) return;
          // Uppy id가 이어 올리기 기록(fingerprint)에 들어가므로 영상마다 다르게 해서, 같은 파일이라도 다른 영상의 업로드에 이어지지 않게 한다
          const u = new UppyCore({ id: `video-${videoId}`, autoProceed: false, restrictions: { maxNumberOfFiles: 1, allowedFileTypes: ['video/*'] } }).use(Tus, {
            endpoint: ENDPOINT,
            chunkSize: CHUNK,
            retryDelays: [0, 1000, 3000, 5000, 10000],
            headers: { Authorization: `Bearer ${token}` },
            removeFingerprintOnSuccess: true,
          });
          uppy.current = u;
          u.on('upload-progress', (_f, p) => update({ sent: p.bytesUploaded, total: p.bytesTotal ?? file.size }));
          u.on('upload-error', (_f, err) => {
            console.error(err); // 서버 응답 원문이 길어서 화면에는 안내만 보여 준다
            update({ state: 'error', error: '인터넷 연결을 확인하고 다시 시도해 주세요. 올린 부분부터 이어집니다.' });
          });
          u.on('upload-success', () => update({ state: 'done', sent: file.size }));
          u.addFile({ name: file.name, type: file.type, data: file, meta: { videoId, filetype: file.type, filename: file.name } });
          await u.upload();
        } catch (err) {
          update({ state: 'error', error: (err as Error).message });
        }
      })();
    },
    [detach],
  );

  const retry = useCallback(async () => {
    if (!task) return;
    detach();
    const id = run.current;
    setTask({ ...task, state: 'uploading', error: undefined });
    try {
      const { uploadToken } = await api<{ uploadToken: string }>(`/api/videos/${task.videoId}/upload-token`, { method: 'POST' });
      if (run.current === id) start({ ...task, token: uploadToken });
    } catch (err) {
      if (run.current === id) setTask({ ...task, state: 'error', error: (err as Error).message });
    }
  }, [task, start, detach]);

  const pause = useCallback(() => {
    if (!uppy.current) return; // 업로더를 불러오는 중
    uppy.current.pauseAll();
    setTask((t) => t && { ...t, state: 'paused' });
  }, []);
  const resume = useCallback(() => {
    uppy.current?.resumeAll();
    setTask((t) => t && { ...t, state: 'uploading' });
  }, []);
  const close = useCallback(() => {
    detach();
    setTask(null);
  }, [detach]);

  const active = task?.state === 'uploading' || task?.state === 'paused';
  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = ''; // 이전 브라우저용. 문구는 브라우저가 정한다
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);

  const value = useMemo(() => ({ task, active, start, retry, pause, resume, close }), [task, active, start, retry, pause, resume, close]);
  return (
    <UploadContext.Provider value={value}>
      {children}
      <UploadDock />
    </UploadContext.Provider>
  );
}
