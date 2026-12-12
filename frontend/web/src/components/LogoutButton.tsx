'use client';

import { useUpload } from './UploadProvider';

export function LogoutButton() {
  const { active, close } = useUpload();
  return (
    <button
      className="link"
      onClick={async () => {
        if (active && !confirm('진행 중인 업로드가 있습니다. 로그아웃하면 업로드가 중단됩니다. 로그아웃할까요?')) return;
        close();
        await fetch('/api/auth/logout', { method: 'POST' });
        location.href = '/';
      }}
    >
      로그아웃
    </button>
  );
}
