import 'server-only';
import { cookies } from 'next/headers';

const API = process.env.API_INTERNAL_URL ?? 'http://localhost:8080';

/** 서버 컴포넌트에서 api 호출. 브라우저의 인증 쿠키(mss_at)를 그대로 전달한다. */
export async function apiGet<T>(path: string): Promise<T | null> {
  const store = await cookies();
  const token = store.get('mss_at')?.value;
  try {
    const res = await fetch(`${API}${path}`, {
      headers: token ? { cookie: `mss_at=${token}` } : {},
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const text = await res.text();
    return text ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
}
