'use client';

import { getFileType } from '@uppy/core/utils';
import { useEffect, useState } from 'react';
import { formatBytes } from '@/lib/format';

const MAX_BYTES = 10 * 1024 ** 3;

/** 영상 파일 하나를 끌어다 놓거나 눌러서 고르는 영역 */
export function FileDrop({ file, onSelect, disabled }: { file: File | null; onSelect: (f: File) => void; disabled: boolean }) {
  const [over, setOver] = useState(false);
  const [error, setError] = useState('');

  // 영역 밖에 놓으면 브라우저가 그 파일을 열면서 페이지(진행 중인 업로드)를 떠나므로 막는다
  useEffect(() => {
    const block = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  }, []);

  const pick = (files: FileList | null) => {
    if (disabled || !files?.length) return;
    const f = files[0];
    if (files.length > 1) return setError('파일은 한 번에 하나만 올릴 수 있습니다.');
    // 브라우저가 형식을 모르는 파일(mkv 등)은 확장자로 판단한다
    if (!getFileType({ name: f.name, type: f.type, data: f } as Parameters<typeof getFileType>[0])?.startsWith('video/')) return setError(`영상 파일이 아닙니다: ${f.name}`);
    if (f.size > MAX_BYTES) return setError(`10GB를 넘는 파일입니다: ${f.name}`);
    setError('');
    onSelect(f);
  };

  return (
    <div>
      <label
        className={`dropzone${over ? ' over' : ''}${disabled ? ' disabled' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
          if (!disabled) setOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          pick(e.dataTransfer.files);
        }}
      >
        <input
          type="file"
          accept="video/*"
          disabled={disabled}
          onChange={(e) => {
            pick(e.target.files);
            e.target.value = ''; // 같은 파일을 다시 골라도 change가 일어나게
          }}
        />
        {file ? (
          <>
            <strong className="filename">{file.name}</strong>
            <span className="muted">
              {formatBytes(file.size)}
              {!disabled && ' · 바꾸려면 다른 파일을 놓거나 누르세요'}
            </span>
          </>
        ) : (
          <>
            <strong>영상 파일을 여기에 끌어다 놓으세요</strong>
            <span className="muted">또는 눌러서 선택 (최대 10GB)</span>
          </>
        )}
      </label>
      {error && <p className="error small" role="alert">{error}</p>}
    </div>
  );
}
