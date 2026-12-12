import { Body, Controller, Delete, Get, Injectable, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { UserId } from '../common/auth';
import { ApiException } from '../common/errors';
import { idParam, intParam, longId, Validate } from '../common/validation';
import { Db } from '../db/db.service';

interface Comment {
  id: number;
  videoId: string;
  userId: number;
  authorName: string;
  text: string;
  createdAt: string;
}

const toDto = (c: Comment) => ({ id: String(c.id), userId: String(c.userId), authorName: c.authorName, text: c.text, createdAt: c.createdAt });

const listSchema = z.object({ cursor: idParam.optional(), limit: intParam(20, 1, 100) });
const createSchema = z.object({ text: z.string().min(1, '비워 둘 수 없습니다').max(1000, '1000자까지 쓸 수 있습니다') });

/** VOD 댓글: 실시간이 필요 없으므로 REST + 커서(id) 페이지네이션 */
@Injectable()
export class CommentService {
  constructor(private readonly db: Db) {}

  async list(videoId: string, cursor: number | undefined, limit: number) {
    const items = await this.db.query<Comment>('SELECT * FROM comments WHERE video_id = $1 AND ($2::bigint IS NULL OR id < $2) ORDER BY id DESC LIMIT $3', [
      videoId,
      cursor ?? null,
      limit,
    ]);
    return { items: items.map(toDto), nextCursor: items.length === limit ? String(items.at(-1)!.id) : null };
  }

  async create(userId: number, videoId: string, text: string) {
    const video = await this.db.one<{ status: string }>('SELECT status FROM videos WHERE id = $1', [videoId]);
    if (!video) throw ApiException.notFound('영상');
    if (video.status !== 'READY') throw ApiException.badRequest('댓글을 달 수 없는 영상입니다');
    const comment = await this.db.one<Comment>(
      'INSERT INTO comments (video_id, user_id, author_name, text) SELECT $1, id, display_name, $3 FROM users WHERE id = $2 RETURNING *',
      [videoId, userId, text.trim()],
    );
    if (!comment) throw ApiException.unauthorized();
    return toDto(comment);
  }

  /** 댓글을 쓴 사람이나 영상 주인이 지울 수 있다 */
  async delete(userId: number, commentId: number): Promise<void> {
    const comment = await this.db.one<{ userId: number; videoOwner: number }>(
      'SELECT c.user_id, v.owner_id AS video_owner FROM comments c JOIN videos v ON v.id = c.video_id WHERE c.id = $1',
      [commentId],
    );
    if (!comment) throw ApiException.notFound('댓글');
    if (comment.userId !== userId && comment.videoOwner !== userId) throw ApiException.forbidden();
    await this.db.run('DELETE FROM comments WHERE id = $1', [commentId]);
  }
}

@Controller('api')
export class CommentController {
  constructor(private readonly service: CommentService) {}

  @Get('videos/:videoId/comments')
  list(@Param('videoId') videoId: string, @Query(new Validate(listSchema)) q: z.infer<typeof listSchema>) {
    return this.service.list(videoId, q.cursor, q.limit);
  }

  @Post('videos/:videoId/comments')
  create(@UserId() userId: number, @Param('videoId') videoId: string, @Body(new Validate(createSchema)) req: z.infer<typeof createSchema>) {
    return this.service.create(userId, videoId, req.text);
  }

  @Delete('comments/:id')
  delete(@UserId() userId: number, @Param('id', longId) id: number) {
    return this.service.delete(userId, id);
  }
}
