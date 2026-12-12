import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ChatPanel } from '@/components/ChatPanel';
import { LivePlayer } from '@/components/LiveClient';
import { SubscribeButton } from '@/components/SubscribeButton';
import { apiGet } from '@/lib/api-server';
import type { Live, Me } from '@/lib/types';

export default async function LivePage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  const [live, me] = await Promise.all([apiGet<Live>(`/api/channels/${handle}/live`), apiGet<Me>('/api/me')]);
  if (!live) notFound();
  return (
    <div className="live-layout">
      <div>
        {live.isLive && live.playbackUrl ? (
          <LivePlayer channelId={live.channelId} src={live.playbackUrl} initialViewers={live.viewers} />
        ) : (
          <div className="player placeholder">오프라인입니다</div>
        )}
        <h1>{live.title}</h1>
        <div className="row">
          <Link href={`/channel/${live.handle}`}>
            <strong>{live.channelName}</strong>
          </Link>
          <SubscribeButton channelId={live.channelId} loggedIn={!!me} own={me?.channel.id === live.channelId} />
        </div>
      </div>
      <ChatPanel room={live.room} loggedIn={!!me} />
    </div>
  );
}
