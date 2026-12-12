import { Uploader } from '@/components/Uploader';
import { apiGet } from '@/lib/api-server';
import type { Video } from '@/lib/types';

export default async function Upload({ searchParams }: { searchParams: Promise<{ resume?: string }> }) {
  const { resume } = await searchParams;
  const video = resume ? await apiGet<Video>(`/api/videos/${resume}`) : null;
  return (
    <>
      <h1>{video ? '이어 올리기' : '영상 업로드'}</h1>
      <Uploader resumeVideo={video ?? undefined} />
    </>
  );
}
