import Link from 'next/link';
import { apiGet } from '@/lib/api-server';
import { formatCount, formatDuration } from '@/lib/format';
import type { SearchResult } from '@/lib/types';

export default async function Search({ searchParams }: { searchParams: Promise<{ q?: string; type?: string; page?: string }> }) {
  const { q = '', type = 'videos', page = '0' } = await searchParams;
  const res = q ? await apiGet<SearchResult>(`/api/search?q=${encodeURIComponent(q)}&type=${type}&page=${page}`) : null;
  const tab = (t: string, label: string) => (
    <Link className={type === t ? 'tab active' : 'tab'} href={`/search?q=${encodeURIComponent(q)}&type=${t}`}>
      {label}
    </Link>
  );
  return (
    <>
      <h1>&ldquo;{q}&rdquo; 검색 결과</h1>
      <div className="row">{tab('videos', '영상')}{tab('channels', '채널')}</div>
      {!res && q && <p className="muted">검색을 사용할 수 없습니다.</p>}
      <ul className="list search-list">
        {res?.hits.map((h) =>
          type === 'channels' ? (
            <li key={String(h.id)}>
              <Link href={`/channel/${h.handle}`}>
                <strong>{String(h.name)}</strong>
              </Link>{' '}
              <span className="muted">
                @{String(h.handle)} · 구독자 {formatCount(Number(h.subscriberCount ?? 0))}명
              </span>
            </li>
          ) : (
            <li key={String(h.id)} className="row">
              <Link href={`/watch/${h.id}`} className="thumb small">
                <img src={String(h.thumbnailUrl)} alt="" loading="lazy" />
                <span className="badge">{formatDuration(h.durationSec as number | null)}</span>
              </Link>
              <div>
                <Link href={`/watch/${h.id}`}>
                  <strong>{String(h.title)}</strong>
                </Link>
                <div className="muted">
                  {String(h.channelName ?? '')} · 조회수 {formatCount(Number(h.viewCount ?? 0))}회
                </div>
              </div>
            </li>
          ),
        )}
      </ul>
      {res && res.hits.length === 0 && <p className="muted">결과가 없습니다.</p>}
      {res && res.total > (Number(page) + 1) * 20 && (
        <Link className="btn secondary" href={`/search?q=${encodeURIComponent(q)}&type=${type}&page=${Number(page) + 1}`}>
          다음
        </Link>
      )}
    </>
  );
}
