import type { NextConfig } from 'next';

/**
 * 운영에서는 Nginx가 /api, /vod, /live, /upload, /ws 를 각 서비스로 보낸다.
 * 로컬 개발(npm run dev)에서는 같은 경로를 여기서 프록시한다. (WebSocket은 NEXT_PUBLIC_CHAT_WS_URL로 직접 연결)
 */
const dev = process.env.NODE_ENV !== 'production';
const api = process.env.API_INTERNAL_URL ?? 'http://localhost:8080';
const media = process.env.DEV_MEDIA_URL ?? 'http://localhost:8088';
const tusd = process.env.DEV_TUSD_URL ?? 'http://localhost:1080';

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  async rewrites() {
    if (!dev) return [];
    return [
      { source: '/api/:path*', destination: `${api}/api/:path*` },
      { source: '/vod/:path*', destination: `${media}/vod/:path*` },
      { source: '/live/:path*', destination: `${media}/live/:path*` },
      { source: '/upload/:path*', destination: `${tusd}/upload/:path*` },
    ];
  },
};

export default nextConfig;
