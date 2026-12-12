'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api-client';
import { formatBytes, timeAgo } from '@/lib/format';
import type { Video } from '@/lib/types';

const STATUS: Record<string, string> = {
  UPLOAD_PENDING: '업로드 대기',
  UPLOADING: '업로드 중',
  UPLOADED: '변환 대기',
  TRANSCODING: '변환 중',
  READY: '공개됨',
  FAILED: '실패',
  UPLOAD_EXPIRED: '업로드 만료',
};

export function StudioVideos() {
  const [videos, setVideos] = useState<Video[]>([]);
  const load = useCallback(() => api<Video[]>('/api/studio/videos').then(setVideos).catch(() => {}), []);

  useEffect(() => {
    void load();
    // 처리 중인 영상이 있으면 5초마다 새로고침
    const t = setInterval(() => {
      setVideos((current) => {
        if (current.some((v) => ['UPLOADED', 'TRANSCODING', 'UPLOADING'].includes(v.status))) void load();
        return current;
      });
    }, 5000);
    return () => clearInterval(t);
  }, [load]);

  const remove = async (id: string) => {
    if (!confirm('영상을 삭제할까요? 되돌릴 수 없습니다.')) return;
    await api(`/api/videos/${id}`, { method: 'DELETE' });
    void load();
  };

  return (
    <table className="table">
      <thead>
        <tr>
          <th>제목</th>
          <th>상태</th>
          <th>공개 범위</th>
          <th>올린 시각</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {videos.map((v) => (
          <tr key={v.id}>
            <td>{v.status === 'READY' ? <Link href={`/watch/${v.id}`}>{v.title}</Link> : v.title}</td>
            <td>
              {STATUS[v.status]}
              {v.status === 'TRANSCODING' && ` ${v.transcodeProgress ?? 0}%`}
              {v.status === 'UPLOADING' && v.upload && ` ${formatBytes(v.upload.uploadedBytes)} / ${formatBytes(v.upload.totalBytes)}`}
              {v.status === 'FAILED' && v.failureReason && <div className="error small">{v.failureReason}</div>}
            </td>
            <td>{v.visibility === 'PUBLIC' ? '공개' : '일부 공개'}</td>
            <td className="muted">{timeAgo(v.createdAt)}</td>
            <td className="row">
              {(v.status === 'UPLOAD_PENDING' || v.status === 'UPLOADING') && <Link href={`/studio/upload?resume=${v.id}`}>이어 올리기</Link>}
              <button className="link" onClick={() => remove(v.id)}>
                삭제
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
