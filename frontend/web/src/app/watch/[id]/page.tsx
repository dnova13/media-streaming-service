import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Comments } from '@/components/Comments';
import { SubscribeButton } from '@/components/SubscribeButton';
import { WatchPlayer } from '@/components/WatchClient';
import { apiGet } from '@/lib/api-server';
import { formatCount, timeAgo } from '@/lib/format';
import type { Me, Video } from '@/lib/types';

export default async function Watch({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [video, me] = await Promise.all([apiGet<Video>(`/api/videos/${id}`), apiGet<Me>('/api/me')]);
  if (!video) notFound();
  return (
    <div className="watch">
      {video.playbackUrl ? (
        <WatchPlayer videoId={video.id} src={video.playbackUrl} poster={video.thumbnailUrl ?? undefined} />
      ) : (
        <div className="player placeholder">
          {video.status === 'FAILED' ? `변환 실패: ${video.failureReason ?? ''}` : `처리 중 (${video.status} ${video.transcodeProgress ?? 0}%)`}
        </div>
      )}
      <h1>{video.title}</h1>
      <div className="row between">
        <div className="row">
          {video.channel && <Link href={`/channel/${video.channel.handle}`}><strong>{video.channel.name}</strong></Link>}
          {video.channel && <SubscribeButton channelId={video.channel.id} loggedIn={!!me} own={me?.channel.id === video.channel.id} />}
        </div>
        <span className="muted">
          조회수 {formatCount(video.viewCount)}회 · {timeAgo(video.publishedAt)}
        </span>
      </div>
      {video.description && <p className="description">{video.description}</p>}
      {video.tags.length > 0 && <p className="muted">{video.tags.map((t) => `#${t}`).join(' ')}</p>}
      <Comments videoId={video.id} userId={me?.userId ?? null} />
    </div>
  );
}
