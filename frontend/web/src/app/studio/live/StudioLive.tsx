'use client';

import { useEffect, useState } from 'react';
import { ChatPanel } from '@/components/ChatPanel';
import { api } from '@/lib/api-client';

interface StudioLiveInfo { ingestUrl: string; streamKey: string; title: string; isLive: boolean; room: string }

export function StudioLive() {
  const [info, setInfo] = useState<StudioLiveInfo | null>(null);
  const [title, setTitle] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [banUser, setBanUser] = useState('');
  const [slow, setSlow] = useState(0);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    api<StudioLiveInfo>('/api/studio/live').then((i) => {
      setInfo(i);
      setTitle(i.title);
    });
  }, []);

  if (!info) return <p className="muted">불러오는 중...</p>;

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      setMsg(ok);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  return (
    <div className="live-layout">
      <div className="form">
        <p>
          상태: <strong>{info.isLive ? '방송 중' : '오프라인'}</strong>
        </p>
        <label>
          서버 주소 (OBS)
          <input readOnly value={info.ingestUrl} />
        </label>
        <label>
          스트림 키
          <div className="row">
            <input readOnly type={showKey ? 'text' : 'password'} value={info.streamKey} />
            <button type="button" className="btn secondary" onClick={() => setShowKey(!showKey)}>
              {showKey ? '숨기기' : '보기'}
            </button>
            <button
              type="button"
              className="btn secondary"
              disabled={info.isLive}
              onClick={() =>
                confirm('스트림 키를 새로 만들까요? 기존 키는 더 이상 쓸 수 없습니다.') &&
                run(async () => setInfo(await api('/api/studio/live/key', { method: 'POST' })), '키를 바꿨습니다')
              }
            >
              재발급
            </button>
          </div>
        </label>
        <label>
          방송 제목
          <div className="row">
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={100} />
            <button
              type="button"
              className="btn"
              onClick={() => run(async () => setInfo(await api('/api/studio/live', { method: 'PATCH', json: { title } })), '저장했습니다')}
            >
              저장
            </button>
          </div>
        </label>
        <h3>채팅 관리</h3>
        <div className="row">
          <input placeholder="사용자 ID" value={banUser} onChange={(e) => setBanUser(e.target.value)} />
          <button type="button" className="btn secondary" onClick={() => run(() => api('/api/studio/chat/ban', { method: 'POST', json: { userId: banUser, seconds: 600 } }), '10분 제한했습니다')}>
            10분 제한
          </button>
          <button type="button" className="btn secondary" onClick={() => run(() => api('/api/studio/chat/ban', { method: 'POST', json: { userId: banUser, seconds: 0 } }), '영구 제한했습니다')}>
            영구 제한
          </button>
          <button type="button" className="btn secondary" onClick={() => run(() => api('/api/studio/chat/unban', { method: 'POST', json: { userId: banUser } }), '제한을 풀었습니다')}>
            해제
          </button>
        </div>
        <div className="row">
          <select value={slow} onChange={(e) => setSlow(Number(e.target.value))}>
            <option value={0}>슬로우 모드 끔</option>
            <option value={5}>5초</option>
            <option value={30}>30초</option>
            <option value={60}>60초</option>
          </select>
          <button type="button" className="btn secondary" onClick={() => run(() => api('/api/studio/chat/slow', { method: 'POST', json: { seconds: slow } }), '적용했습니다')}>
            적용
          </button>
          <button type="button" className="btn secondary" onClick={() => confirm('채팅창을 비울까요?') && run(() => api('/api/studio/chat/clear', { method: 'POST' }), '비웠습니다')}>
            채팅 비우기
          </button>
        </div>
        {msg && <p className="muted">{msg}</p>}
      </div>
      <ChatPanel room={info.room} loggedIn />
    </div>
  );
}
