'use client';

import { formatBytes } from '@/lib/format';
import { useUpload } from './UploadProvider';

/** 진행률과 조작 버튼. 업로드 화면과 오른쪽 아래 표시가 함께 쓴다 */
export function UploadStatus({ children }: { children?: React.ReactNode }) {
  const { task, retry, pause, resume } = useUpload();
  if (!task) return null;
  const pct = task.total ? Math.floor((task.sent / task.total) * 100) : 0;
  return (
    <>
      {task.state === 'done' ? (
        <div className="muted">업로드 완료. 변환이 끝나면 공개됩니다.</div>
      ) : (
        <div className="small">
          <progress value={pct} max={100} aria-label="업로드 진행률" />
          {pct}% ({formatBytes(task.sent)} / {formatBytes(task.total)}){task.state === 'paused' && ' · 일시정지됨'}
        </div>
      )}
      {task.state === 'error' && (
        <div className="error small" role="alert">
          업로드가 중단됐습니다. {task.error}
        </div>
      )}
      <div className="row">
        {task.state === 'uploading' && (
          <button type="button" className="btn secondary" onClick={pause}>
            일시정지
          </button>
        )}
        {task.state === 'paused' && (
          <button type="button" className="btn" onClick={resume}>
            계속
          </button>
        )}
        {task.state === 'error' && (
          <button type="button" className="btn" onClick={() => void retry()}>
            다시 시도
          </button>
        )}
        {children}
      </div>
    </>
  );
}
