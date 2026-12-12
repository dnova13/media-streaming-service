'use client';

export function LogoutButton() {
  return (
    <button
      className="link"
      onClick={async () => {
        await fetch('/api/auth/logout', { method: 'POST' });
        location.href = '/';
      }}
    >
      로그아웃
    </button>
  );
}
