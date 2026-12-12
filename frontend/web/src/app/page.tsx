import Link from 'next/link';
import { VideoGrid } from '@/components/VideoCard';
import { apiGet } from '@/lib/api-server';
import type { Live, Video, VideoPage } from '@/lib/types';

export default async function Home({ searchParams }: { searchParams: Promise<{ cursor?: string }> }) {
  const { cursor } = await searchParams;
  const [lives, trending, latest] = await Promise.all([
    apiGet<Live[]>('/api/lives'),
    cursor ? Promise.resolve(null) : apiGet<Video[]>('/api/videos/trending?limit=8'),
    apiGet<VideoPage>(`/api/videos?limit=24${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`),
  ]);
  return (
    <>
      {!!lives?.length && (
        <section>
          <h2>지금 라이브</h2>
          <div className="grid">
            {lives.map((l) => (
              <Link key={l.channelId} href={`/channel/${l.handle}/live`} className="card">
                <div className="thumb live-thumb">
                  <span className="badge live">LIVE · {l.viewers}명</span>
                </div>
                <div className="card-body">
                  <div className="card-title">{l.title}</div>
                  <div className="muted">{l.channelName}</div>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}
      {!!trending?.length && (
        <section>
          <h2>오늘의 인기</h2>
          <VideoGrid videos={trending} />
        </section>
      )}
      <section>
        <h2>최신 영상</h2>
        <VideoGrid videos={latest?.items ?? []} />
        {latest?.nextCursor && (
          <p>
            <Link className="btn secondary" href={`/?cursor=${encodeURIComponent(latest.nextCursor)}`}>
              다음
            </Link>
          </p>
        )}
      </section>
    </>
  );
}
