import Link from 'next/link';
import { LogoutButton } from './LogoutButton';

export function Header({ user }: { user: { displayName: string; handle: string } | null }) {
  return (
    <header className="header">
      <Link href="/" className="logo">
        MSS
      </Link>
      <form action="/search" className="search">
        <input name="q" placeholder="검색" />
      </form>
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
