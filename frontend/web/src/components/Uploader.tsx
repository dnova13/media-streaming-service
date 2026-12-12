'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api-client';
import { formatBytes } from '@/lib/format';
import type { Video } from '@/lib/types';
import { fetchUploadedBytes, findUploadRecord, isSameFile, listUploadRecords, type UploadRecord } from '@/lib/upload-records';
import { FileDrop } from './FileDrop';
import { useUpload } from './UploadProvider';
import { UploadStatus } from './UploadStatus';

/** 파일명으로 만든 제목: 확장자를 빼고 100자까지. macOS 파일명은 한글 자모가 분리돼 있을 수 있어 NFC로 합친다 */
function titleFromFile(file: File): string {
  const name = file.name.normalize('NFC');
  return (name.replace(/\.[^.]+$/, '').trim() || name).slice(0, 100).replace(/[\uD800-\uDBFF]$/, '');
}

interface CreateResponse { video: Video; uploadToken: string; uploadTokenExpiresAt: string }

/**
 * 업로드 화면. 전송은 UploadProvider가 맡으므로 이 화면을 나가도 계속된다.
 * - 진행 중인 업로드가 있으면 그 상태를, 없으면 파일 선택과 정보 입력을 보여 준다
 */
export function Uploader({ resumeVideo }: { resumeVideo?: Video }) {
  const { task, active, close } = useUpload();
  // 끝났거나 실패한 업로드가 남아 있어도 다른 영상을 이어 올리러 왔으면 입력 화면을 보여 준다
  if (!task || (!active && resumeVideo && resumeVideo.id !== task.videoId)) return <UploadForm key={resumeVideo?.id ?? 'new'} resumeVideo={resumeVideo} />;
  return (
    <div className="form">
      {active && resumeVideo && resumeVideo.id !== task.videoId && <p className="notice">다른 영상을 올리는 중입니다. 끝난 뒤에 "{resumeVideo.title}"을(를) 이어 올릴 수 있습니다.</p>}
      <div>
        <div>영상: {task.title}</div>
        <div className="muted filename">{task.file.name.normalize('NFC')}</div>
      </div>
      <UploadStatus>
        {task.state === 'done' && <Link href="/studio">내 영상 보기</Link>}
        {!active && (
          <Link href="/studio/upload" onClick={close}>
            다른 영상 올리기
          </Link>
        )}
      </UploadStatus>
      {active && <p className="muted">다른 화면으로 옮겨도 업로드는 계속됩니다. 탭을 닫거나 새로고침하면 중단됩니다.</p>}
    </div>
  );
}

/**
 * 파일 선택과 정보 입력.
 * - 새 영상: POST /api/videos 로 영상과 업로드 토큰을 받는다
 * - 이어 올리기: 같은 파일을 다시 고르면 tus-js-client의 fingerprint로 끊긴 지점부터 올린다
 */
function UploadForm({ resumeVideo }: { resumeVideo?: Video }) {
  const { start } = useUpload();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState(resumeVideo?.title ?? '');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<'PUBLIC' | 'UNLISTED'>('PUBLIC');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [record, setRecord] = useState<UploadRecord>(); // 이 영상을 올리다 만 기록
  const [uploaded, setUploaded] = useState<number>(); // 업로드 서버에 저장된 양
  const [expired, setExpired] = useState(false);
  const [unfinished, setUnfinished] = useState<UploadRecord>(); // 새 업로드인데 같은 파일을 올리다 만 다른 영상이 있음

  // 이어 올리기 화면: 어디까지 올라갔는지 확인. 서버에서 만료됐으면 기록이 없는 것으로 본다
  useEffect(() => {
    const r = resumeVideo && findUploadRecord(resumeVideo.id);
    if (!r) return;
    setRecord(r);
    let ignore = false;
    void fetchUploadedBytes(r).then((bytes) => {
      if (ignore) return;
      if (bytes === null) setExpired(true);
      else setUploaded(bytes);
    });
    return () => {
      ignore = true;
    };
  }, [resumeVideo]);

  const select = (f: File) => {
    setFile(f);
    if (!resumeVideo) setUnfinished(listUploadRecords().find((r) => isSameFile(r, f)));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file || busy) return;
    setBusy(true);
    setError('');
    try {
      if (resumeVideo) {
        const { uploadToken } = await api<{ uploadToken: string }>(`/api/videos/${resumeVideo.id}/upload-token`, { method: 'POST' });
        start({ videoId: resumeVideo.id, title: resumeVideo.title, file, token: uploadToken });
      } else {
        const { video, uploadToken } = await api<CreateResponse>('/api/videos', { method: 'POST', json: { title: title.trim() || titleFromFile(file), description, visibility } });
        start({ videoId: video.id, title: video.title, file, token: uploadToken });
      }
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const mismatch = !!(file && record && !expired && !isSameFile(record, file));
  const canResume = !!(file && record && !expired && !mismatch);
  return (
    <form onSubmit={submit} className="form">
      {resumeVideo && (
        <div className="notice">
          <div>영상: {resumeVideo.title}</div>
          {record ? (
            <>
              <div>
                올리던 파일: <strong className="filename">{record.filename}</strong> ({formatBytes(record.size)})
              </div>
              {!file && (
                <div className="muted">
                  {expired
                    ? '중단된 지 오래되어 서버의 진행분이 삭제됐습니다. 파일을 선택하면 처음부터 올립니다.'
                    : `이 파일을 다시 선택하면 ${uploaded ? `${formatBytes(uploaded)} (${Math.floor((uploaded / record.size) * 100)}%) 지점부터` : '끊긴 지점부터'} 이어 올립니다.`}
                </div>
              )}
            </>
          ) : (
            <div className="muted">이 브라우저에는 올리던 파일의 기록이 없습니다. 파일을 선택하면 처음부터 올립니다.</div>
          )}
        </div>
      )}
      <FileDrop file={file} onSelect={select} disabled={busy} />
      {mismatch && <p className="error small">올리던 파일과 다릅니다. 이 파일로 올리면 기존 진행분을 버리고 처음부터 시작합니다.</p>}
      {unfinished && (
        <p className="notice">
          <strong className="filename">{unfinished.filename}</strong> 파일은 올리다 만 기록이 있습니다.{' '}
          <Link href={`/studio/upload?resume=${unfinished.videoId}`} className="accent">
            이어 올리기
          </Link>
          <span className="muted"> (그냥 업로드하면 새 영상으로 처음부터 올립니다)</span>
        </p>
      )}
      {!resumeVideo && (
        <>
          {file && (
            <label>
              원본 파일명
              <div className="row">
                <input value={file.name.normalize('NFC')} readOnly onFocus={(e) => e.target.select()} />
                <button type="button" className="btn secondary" disabled={busy} onClick={() => setTitle(titleFromFile(file))}>
                  제목에 넣기
                </button>
              </div>
            </label>
          )}
          <label>
            제목
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={busy}
              maxLength={100}
              placeholder={file ? titleFromFile(file) : '비워 두면 파일명이 제목이 됩니다'}
            />
            {file && !title.trim() && <span className="muted small">비워 두면 원본 파일명이 제목이 됩니다.</span>}
          </label>
          <label>
            설명
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} disabled={busy} rows={4} />
          </label>
          <label>
            공개 범위
            <select value={visibility} onChange={(e) => setVisibility(e.target.value as 'PUBLIC' | 'UNLISTED')} disabled={busy}>
              <option value="PUBLIC">공개</option>
              <option value="UNLISTED">일부 공개 (링크가 있는 사람만)</option>
            </select>
          </label>
        </>
      )}
      <div className="row">
        <button className="btn" disabled={!file || busy}>
          {mismatch ? '처음부터 업로드' : canResume ? '이어 올리기' : '업로드'}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </form>
  );
}
