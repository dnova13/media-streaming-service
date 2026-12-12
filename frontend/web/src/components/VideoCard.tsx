import Link from 'next/link';
import type { Video } from '@/lib/types';
import { formatCount, formatDuration, timeAgo } from '@/lib/format';

export function VideoCard({ video }: { video: Video }) {
  return (
    <Link href={`/watch/${video.id}`} className="card">
      <div className="thumb">
        {video.thumbnailUrl ? <img src={video.thumbnailUrl} alt="" loading="lazy" /> : <div className="thumb-empty" />}
        {video.durationSec != null && <span className="badge">{formatDuration(video.durationSec)}</span>}
      </div>
      <div className="card-body">
        <div className="card-title">{video.title}</div>
        <div className="muted">{video.channel?.name}</div>
        <div className="muted">
          조회수 {formatCount(video.viewCount)}회 · {timeAgo(video.publishedAt)}
        </div>
      </div>
    </Link>
  );
}

export function VideoGrid({ videos, empty = '영상이 없습니다' }: { videos: Video[]; empty?: string }) {
  if (videos.length === 0) return <p className="muted">{empty}</p>;
  return (
    <div className="grid">
      {videos.map((v) => (
        <VideoCard key={v.id} video={v} />
      ))}
    </div>
  );
}
