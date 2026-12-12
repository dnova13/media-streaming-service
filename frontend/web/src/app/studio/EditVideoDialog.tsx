'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api-client';
import type { Video, Visibility } from '@/lib/types';

/** 영상 정보(제목, 설명, 태그, 공개 범위) 수정. 영상 파일 자체는 바꾸지 않는다 */
export function EditVideoDialog({ video, onClose, onSaved }: { video: Video; onClose: () => void; onSaved: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(video.title);
  const [description, setDescription] = useState(video.description);
  const [tags, setTags] = useState(video.tags.join(', '));
  const [visibility, setVisibility] = useState<Visibility>(video.visibility);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setError('제목을 입력하세요.');
    setSaving(true);
    setError('');
    try {
      await api(`/api/videos/${video.id}`, {
        method: 'PATCH',
        json: { title, description, visibility, tags: tags.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean) },
      });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  };

  return (
    <dialog ref={ref} className="dialog" aria-labelledby="edit-video-title" onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <form onSubmit={save} className="form">
        <h2 id="edit-video-title">영상 정보 수정</h2>
        <label>
          제목
          <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={100} />
        </label>
        <label>
          설명
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={5} maxLength={5000} />
        </label>
        <label>
          태그 (쉼표로 구분)
          <input value={tags} onChange={(e) => setTags(e.target.value)} maxLength={500} placeholder="여행, 제주" />
        </label>
        <label>
          공개 범위
          <select value={visibility} onChange={(e) => setVisibility(e.target.value as Visibility)}>
            <option value="PUBLIC">공개</option>
            <option value="UNLISTED">일부 공개 (링크가 있는 사람만)</option>
          </select>
        </label>
        {error && <p className="error small" role="alert">{error}</p>}
        <div className="row">
          <button className="btn" disabled={saving}>
            {saving ? '저장 중…' : '저장'}
          </button>
          <button type="button" className="btn secondary" onClick={onClose}>
            취소
          </button>
        </div>
      </form>
    </dialog>
  );
}
