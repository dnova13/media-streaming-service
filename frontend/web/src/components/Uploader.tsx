'use client';

import Uppy from '@uppy/core';
import Tus from '@uppy/tus';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api-client';
import { formatBytes } from '@/lib/format';
import type { Video } from '@/lib/types';

const ENDPOINT = process.env.NEXT_PUBLIC_UPLOAD_URL ?? '/upload/';
const CHUNK = 16 * 1024 * 1024;

interface CreateResponse { video: Video; uploadToken: string; uploadTokenExpiresAt: string }

/**
 * tus 이어 올리기 업로더.
 * - 메타데이터 입력 → POST /api/videos 로 영상과 업로드 토큰을 받는다
 * - tusd 에 Authorization: Bearer {업로드 토큰}, metadata.videoId 를 보낸다
 * - 같은 파일을 다시 고르면 tus-js-client 의 fingerprint 로 이어 올린다
 */
export function Uploader({ resumeVideo }: { resumeVideo?: Video }) {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState(resumeVideo?.title ?? '');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<'PUBLIC' | 'UNLISTED'>('PUBLIC');
  const [progress, setProgress] = useState<{ sent: number; total: number } | null>(null);
  const [state, setState] = useState<'idle' | 'uploading' | 'paused' | 'done' | 'error'>('idle');
  const [message, setMessage] = useState('');
  const uppy = useRef<Uppy | null>(null);

  useEffect(() => () => uppy.current?.destroy(), []);

  const start = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setState('uploading');
    setMessage('');
    try {
      let videoId: string;
      let token: string;
      if (resumeVideo) {
        videoId = resumeVideo.id;
        token = (await api<{ uploadToken: string }>(`/api/videos/${videoId}/upload-token`, { method: 'POST' })).uploadToken;
      } else {
        const res = await api<CreateResponse>('/api/videos', { method: 'POST', json: { title, description, visibility } });
        videoId = res.video.id;
        token = res.uploadToken;
      }
      uppy.current?.destroy();
      const u = new Uppy({ autoProceed: false, restrictions: { maxNumberOfFiles: 1, allowedFileTypes: ['video/*'] } }).use(Tus, {
        endpoint: ENDPOINT,
        chunkSize: CHUNK,
        retryDelays: [0, 1000, 3000, 5000, 10000],
        headers: { Authorization: `Bearer ${token}` },
        removeFingerprintOnSuccess: true,
      });
      u.on('upload-progress', (_f, p) => setProgress({ sent: p.bytesUploaded, total: p.bytesTotal ?? file.size }));
      u.on('upload-error', (_f, err) => {
        setState('error');
        setMessage(err?.message ?? '업로드 실패');
      });
      u.on('complete', (r) => {
        if (r.successful?.length) {
          setState('done');
          setMessage('업로드 완료. 변환이 끝나면 공개됩니다.');
        }
      });
      u.addFile({ name: file.name, type: file.type, data: file, meta: { videoId, filetype: file.type, filename: file.name } });
      uppy.current = u;
      await u.upload();
    } catch (err) {
      setState('error');
      setMessage((err as Error).message);
    }
  };

  const pause = () => {
    uppy.current?.pauseAll();
    setState('paused');
  };
  const resume = () => {
    uppy.current?.resumeAll();
    setState('uploading');
  };

  const pct = progress ? Math.floor((progress.sent / progress.total) * 100) : 0;
  return (
    <form onSubmit={start} className="form">
      {resumeVideo && <p className="muted">"{resumeVideo.title}" 이어 올리기: 같은 파일을 선택하세요.</p>}
      <label>
        영상 파일 (최대 10GB)
        <input type="file" accept="video/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} disabled={state === 'uploading'} />
      </label>
      {!resumeVideo && (
        <>
          <label>
            제목
            <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={100} />
          </label>
          <label>
            설명
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={4} />
          </label>
          <label>
            공개 범위
            <select value={visibility} onChange={(e) => setVisibility(e.target.value as 'PUBLIC' | 'UNLISTED')}>
              <option value="PUBLIC">공개</option>
              <option value="UNLISTED">일부 공개 (링크가 있는 사람만)</option>
            </select>
          </label>
        </>
      )}
      {progress && (
        <div>
          <progress value={pct} max={100} /> {pct}% ({formatBytes(progress.sent)} / {formatBytes(progress.total)})
        </div>
      )}
      <div className="row">
        {state === 'idle' || state === 'error' ? (
          <button className="btn" disabled={!file}>
            업로드
          </button>
        ) : null}
        {state === 'uploading' && (
          <button type="button" className="btn secondary" onClick={pause}>
            일시정지
          </button>
        )}
        {state === 'paused' && (
          <button type="button" className="btn" onClick={resume}>
            계속
          </button>
        )}
      </div>
      {message && <p className={state === 'error' ? 'error' : 'muted'}>{message}</p>}
    </form>
  );
}
