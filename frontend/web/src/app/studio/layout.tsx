import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiGet } from '@/lib/api-server';
import type { Me } from '@/lib/types';

export default async function StudioLayout({ children }: { children: React.ReactNode }) {
  const me = await apiGet<Me>('/api/me');
  if (!me) redirect('/login');
  return (
    <div className="studio">
      <nav className="studio-nav">
        <Link href="/studio">내 영상</Link>
        <Link href="/studio/upload">업로드</Link>
        <Link href="/studio/live">라이브</Link>
      </nav>
      <div>{children}</div>
    </div>
  );
}
