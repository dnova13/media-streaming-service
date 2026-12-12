'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useUpload } from './UploadProvider';
import { UploadStatus } from './UploadStatus';

/** 업로드 화면 밖에서 보이는 작은 진행 표시 */
export function UploadDock() {
  const { task, active, close } = useUpload();
  const pathname = usePathname();
  if (!task || pathname === '/studio/upload') return null;
  return (
    <aside className="upload-dock" aria-label="업로드 진행 상황">
      <div className="row between">
        <strong className="upload-dock-title">{task.title}</strong>
        {!active && (
          <button type="button" className="link" onClick={close} aria-label="닫기">
            ✕
          </button>
        )}
      </div>
      <UploadStatus>
        {task.state === 'done' ? <Link href="/studio">내 영상 보기</Link> : <Link href="/studio/upload">업로드 화면</Link>}
      </UploadStatus>
    </aside>
  );
}
