/**
 * 올리다 만 업로드 기록 조회.
 * tus-js-client가 이어 올리기용으로 localStorage에 남기는 항목(tus::{지문}::{번호})을 읽는다.
 * 이 기록이 있는 브라우저에서만 이어 올릴 수 있으므로, 서버가 아니라 여기서 파일명을 찾는다.
 */
export interface UploadRecord {
  videoId: string;
  filename: string;
  size: number;
  uploadUrl: string;
  createdAt: number;
}

export function listUploadRecords(): UploadRecord[] {
  const records: UploadRecord[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith('tus::')) continue;
      try {
        const u = JSON.parse(localStorage.getItem(key) ?? '');
        const { videoId, filename } = u.metadata ?? {};
        if (videoId && filename && u.uploadUrl) records.push({ videoId, filename, size: u.size, uploadUrl: u.uploadUrl, createdAt: Date.parse(u.creationTime) || 0 });
      } catch {
        // 깨진 항목은 무시
      }
    }
  } catch {
    // localStorage를 쓸 수 없는 환경: 기록 없음으로 취급
  }
  return records.sort((a, b) => b.createdAt - a.createdAt);
}

export const findUploadRecord = (videoId: string) => listUploadRecords().find((r) => r.videoId === videoId);

export const isSameFile = (r: UploadRecord, f: File) => r.filename === f.name && r.size === f.size;

/** 업로드 서버에 실제로 저장된 양. 업로드가 만료·삭제됐으면 null, 확인하지 못하면 undefined */
export async function fetchUploadedBytes(r: UploadRecord): Promise<number | null | undefined> {
  try {
    const res = await fetch(r.uploadUrl, { method: 'HEAD', headers: { 'Tus-Resumable': '1.0.0' }, cache: 'no-store' });
    if (res.status === 404 || res.status === 410) return null;
    const offset = res.headers.get('Upload-Offset');
    return res.ok && offset !== null ? Number(offset) : undefined;
  } catch {
    return undefined;
  }
}
