import type { Metadata } from 'next';
import { Header } from '@/components/Header';
import { UploadProvider } from '@/components/UploadProvider';
import { apiGet } from '@/lib/api-server';
import type { Me } from '@/lib/types';
import './globals.css';

export const metadata: Metadata = { title: 'MSS', description: 'VOD와 라이브 스트리밍' };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const me = await apiGet<Me>('/api/me');
  return (
    <html lang="ko">
      <body>
        <UploadProvider>
          <Header user={me ? { displayName: me.displayName, handle: me.channel.handle } : null} />
          <main className="main">{children}</main>
        </UploadProvider>
      </body>
    </html>
  );
}
