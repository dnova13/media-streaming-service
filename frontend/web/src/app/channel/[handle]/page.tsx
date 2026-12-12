import Link from 'next/link';
import { notFound } from 'next/navigation';
import { SubscribeButton } from '@/components/SubscribeButton';
import { VideoGrid } from '@/components/VideoCard';
import { apiGet } from '@/lib/api-server';
import { formatCount } from '@/lib/format';
import type { Channel, Me, VideoPage } from '@/lib/types';

export default async function ChannelPage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  const [channel, me] = await Promise.all([apiGet<Channel>(`/api/channels/${handle}`), apiGet<Me>('/api/me')]);
  if (!channel) notFound();
  const videos = await apiGet<VideoPage>(`/api/videos?channelId=${channel.id}&limit=48`);
  return (
    <>
      <div className="row between channel-head">
        <div>
          <h1>{channel.name}</h1>
          <div className="muted">
            @{channel.handle} · 구독자 {formatCount(channel.subscriberCount)}명
          </div>
          {channel.description && <p>{channel.description}</p>}
        </div>
        <div className="row">
          {channel.isLive && (
            <Link className="btn live" href={`/channel/${channel.handle}/live`}>
              LIVE 보기
            </Link>
          )}
          <SubscribeButton channelId={channel.id} loggedIn={!!me} own={me?.channel.id === channel.id} />
        </div>
      </div>
      <VideoGrid videos={videos?.items ?? []} empty="아직 올린 영상이 없습니다" />
    </>
  );
}
