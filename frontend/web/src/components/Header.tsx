import Form from 'next/form';
import Link from 'next/link';
import { LogoutButton } from './LogoutButton';

export function Header({ user }: { user: { displayName: string; handle: string } | null }) {
  return (
    <header className="header">
      <Link href="/" className="logo">
        MSS
      </Link>
      {/* 페이지를 새로 열면 진행 중인 업로드가 끊기므로 next/form으로 화면만 옮긴다 */}
      <Form action="/search" className="search">
        <input name="q" placeholder="검색" />
      </Form>
      <nav className="row">
        {user ? (
          <>
            <Link href="/studio">스튜디오</Link>
            <Link href={`/channel/${user.handle}`}>{user.displayName}</Link>
            <LogoutButton />
          </>
        ) : (
          <>
            <Link href="/login">로그인</Link>
            <Link href="/signup" className="btn">
              가입
            </Link>
          </>
        )}
      </nav>
    </header>
  );
}
