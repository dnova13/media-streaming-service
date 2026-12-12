import type { Channel } from '../channel/channel';

export type VideoStatus = 'UPLOAD_PENDING' | 'UPLOADING' | 'UPLOADED' | 'TRANSCODING' | 'READY' | 'FAILED' | 'UPLOAD_EXPIRED';
/** 비공개(PRIVATE)는 아직 미정 사항이라 제외 */
export type Visibility = 'PUBLIC' | 'UNLISTED';

/** videos 표의 한 줄 */
export interface Video {
  id: string;
  channelId: number;
  ownerId: number;
  title: string;
  description: string;
  tags: string;
  visibility: Visibility;
  status: VideoStatus;
  durationSec: number | null;
  transcodeProgress: number;
  totalBytes: number | null;
  uploadedBytes: number;
  tusUploadId: string | null;
  sourceKey: string | null;
  sourceDeleted: boolean;
  failureReason: string | null;
  liveSessionId: number | null;
  viewCount: number;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  publishedAt: string | null;
  failedAt: string | null;
}

/** 공개 목록과 검색에 나오는 영상의 조건 */
export const LISTED = "status = 'READY' AND visibility = 'PUBLIC'";
export const isListed = (v: Video) => v.status === 'READY' && v.visibility === 'PUBLIC';

export const canUpload = (v: Video) => v.status === 'UPLOAD_PENDING' || v.status === 'UPLOADING';

export const tagList = (v: Video) => v.tags.split(',').map((t) => t.trim()).filter(Boolean);
export const joinTags = (tags: string[]) => tags.map((t) => t.trim()).join(',').slice(0, 500);

/** owner가 true면 스튜디오(소유자)용 항목도 채운다 */
export function toVideoDto(v: Video, channel: Channel | null | undefined, owner = false) {
  const ready = v.status === 'READY';
  return {
    id: v.id,
    title: v.title,
    description: v.description,
    tags: tagList(v),
    visibility: v.visibility,
    status: v.status,
    durationSec: v.durationSec,
    viewCount: v.viewCount,
    publishedAt: v.publishedAt,
    createdAt: v.createdAt,
    channel: channel ? { id: String(channel.id), handle: channel.handle, name: channel.name } : null,
    playbackUrl: ready ? `/vod/${v.id}/master.m3u8` : null,
    thumbnailUrl: ready ? `/vod/${v.id}/thumbs/poster.jpg` : null,
    upload: owner ? { uploadedBytes: v.uploadedBytes, totalBytes: v.totalBytes, lastActivityAt: v.lastActivityAt } : null,
    transcodeProgress: owner ? v.transcodeProgress : null,
    failureReason: owner ? v.failureReason : null,
  };
}

export type VideoDto = ReturnType<typeof toVideoDto>;
