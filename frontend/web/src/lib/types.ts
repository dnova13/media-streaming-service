/** api 응답 타입 (backend/api-spring DTO와 맞춘다) */
export type VideoStatus = 'UPLOAD_PENDING' | 'UPLOADING' | 'UPLOADED' | 'TRANSCODING' | 'READY' | 'FAILED' | 'UPLOAD_EXPIRED';
export type Visibility = 'PUBLIC' | 'UNLISTED';

export interface ChannelRef { id: string; handle: string; name: string }

export interface Video {
  id: string;
  title: string;
  description: string;
  tags: string[];
  visibility: Visibility;
  status: VideoStatus;
  durationSec: number | null;
  viewCount: number;
  publishedAt: string | null;
  createdAt: string;
  channel: ChannelRef | null;
  playbackUrl: string | null;
  thumbnailUrl: string | null;
  upload?: { uploadedBytes: number; totalBytes: number | null; lastActivityAt: string } | null;
  transcodeProgress?: number | null;
  failureReason?: string | null;
}

export interface VideoPage { items: Video[]; nextCursor: string | null }

export interface Channel {
  id: string;
  handle: string;
  name: string;
  description: string;
  subscriberCount: number;
  isLive: boolean;
  liveTitle: string;
}

export interface Live {
  channelId: string;
  handle: string;
  channelName: string;
  isLive: boolean;
  title: string;
  startedAt: string | null;
  viewers: number;
  room: string;
  playbackUrl: string | null;
}

export interface Me { userId: string; email: string; displayName: string; channel: Channel }

export interface Comment { id: string; userId: string; authorName: string; text: string; createdAt: string }

export interface SearchResult { hits: Record<string, unknown>[]; total: number }
