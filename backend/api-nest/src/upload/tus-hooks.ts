import { Body, Controller, Injectable, Logger, Post } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { newSecret } from '../common/ids';
import { TokenService } from '../common/token.service';
import { config } from '../config';
import { Db } from '../db/db.service';
import { RAW_PREFIX, videoIdOf } from '../storage/object-storage';
import { canUpload, type Video } from '../video/video.model';
import { VideoService } from '../video/video.service';
import { INTERNAL_HEADER, TusdClient } from './tusd.client';

/** tusd v2 HTTP 훅 요청 (https://tus.github.io/tusd/advanced-topics/hooks/) */
interface HookRequest {
  Type: string;
  Event: {
    Upload: { ID: string; Size: number; Offset: number; MetaData: Record<string, string> | null };
    HTTPRequest: { Header: Record<string, string[]> | null };
  };
}

/** tusd v2 HTTP 훅 응답 */
interface HookResponse {
  HTTPResponse?: { StatusCode: number; Body?: string; Header?: Record<string, string> };
  RejectUpload?: boolean;
  RejectTermination?: boolean;
  ChangeFileInfo?: { ID: string };
}

const reject = (status: number, code: string, message: string): HookResponse => ({
  HTTPResponse: { StatusCode: status, Body: JSON.stringify({ code, message }), Header: { 'Content-Type': 'application/json' } },
  RejectUpload: true,
});

function header(req: HookRequest, name: string): string | undefined {
  const entry = Object.entries(req.Event.HTTPRequest.Header ?? {}).find(([k]) => k.toLowerCase() === name.toLowerCase());
  return entry?.[1]?.[0];
}

/** 훅이 이 영상의 현재 업로드에서 온 것일 때만 맞는 조건. s3store는 ID 뒤에 +{multipartId}를 붙이므로 그 앞까지만 비교한다 */
const CURRENT_UPLOAD = "id = $1 AND split_part(tus_upload_id, '+', 1) = split_part($2, '+', 1)";

const bearer = (req: HookRequest) => header(req, 'Authorization')?.replace(/^Bearer /, '').trim();

function isInternal(token: string | undefined): boolean {
  const [a, b] = [Buffer.from(token ?? ''), Buffer.from(config.internalToken)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * tusd 훅 처리. tusd 업로드 ID를 "{videoId}.{시도ID}"로 바꿔서(ChangeFileInfo.ID)
 * 원본이 raw/{videoId}.{시도ID} 에 저장되게 한다 (filestore, s3store 공통).
 * 시도마다 ID를 바꾸는 이유: 늦게 도착한 이전 업로드의 훅이 새 업로드 상태를 덮어쓰지 않게 하기 위해.
 */
@Injectable()
export class TusHookService {
  private readonly log = new Logger(TusHookService.name);

  constructor(
    private readonly db: Db,
    private readonly videos: VideoService,
    private readonly tokens: TokenService,
    private readonly tusd: TusdClient,
  ) {}

  async handle(req: HookRequest): Promise<HookResponse> {
    const upload = req.Event.Upload;
    const videoId = videoIdOf(upload.ID ?? '');
    switch (req.Type) {
      case 'pre-create':
        return this.preCreate(req);
      case 'pre-terminate':
        return this.preTerminate(req, videoId);
      case 'post-create':
        // s3store에서는 여기서 전체 ID를 알게 된다 (삭제할 때 필요)
        await this.db.run(`UPDATE videos SET tus_upload_id = $2, updated_at = now(), last_activity_at = now() WHERE ${CURRENT_UPLOAD}`, [videoId, upload.ID]);
        break;
      case 'post-receive':
        await this.db.run(
          `UPDATE videos SET uploaded_bytes = $3, updated_at = now(), last_activity_at = now() WHERE ${CURRENT_UPLOAD} AND status = 'UPLOADING'`,
          [videoId, upload.ID, upload.Offset],
        );
        break;
      case 'post-finish':
        await this.postFinish(videoId, upload.ID, upload.Size);
        break;
      case 'post-terminate':
        await this.db.run(
          `UPDATE videos SET tus_upload_id = NULL, updated_at = now(), last_activity_at = now(),
             uploaded_bytes = CASE WHEN status = 'UPLOADING' THEN 0 ELSE uploaded_bytes END,
             status = CASE WHEN status = 'UPLOADING' THEN 'UPLOAD_PENDING' ELSE status END
           WHERE ${CURRENT_UPLOAD}`,
          [videoId, upload.ID],
        );
        break;
    }
    return {};
  }

  private async preCreate(req: HookRequest): Promise<HookResponse> {
    const { Size: size, MetaData: meta } = req.Event.Upload;
    const token = bearer(req);
    if (!token) return reject(401, 'UNAUTHORIZED', '업로드 토큰이 없습니다');
    const claims = await this.tokens.verifyUpload(token);
    if (!claims) return reject(401, 'UNAUTHORIZED', '업로드 토큰이 유효하지 않습니다');
    if (!claims.vid || meta?.videoId !== claims.vid) return reject(400, 'BAD_REQUEST', 'videoId 메타데이터가 토큰과 다릅니다');
    const fileType = meta.filetype ?? meta.type ?? '';
    if (fileType && !fileType.startsWith('video/')) return reject(415, 'UNSUPPORTED_TYPE', '영상 파일만 올릴 수 있습니다');
    if (!(size > 0 && size <= config.upload.maxSizeBytes)) return reject(413, 'TOO_LARGE', '파일 크기가 허용 범위를 벗어났습니다');

    const video = await this.db.one<Video>('SELECT * FROM videos WHERE id = $1', [claims.vid]);
    if (!video) return reject(404, 'NOT_FOUND', '영상을 찾을 수 없습니다');
    if (String(video.ownerId) !== claims.sub) return reject(403, 'FORBIDDEN', '권한이 없습니다');
    if (!canUpload(video)) return reject(409, 'INVALID_STATE', '업로드할 수 없는 상태입니다');

    if (video.tusUploadId) await this.tusd.terminate(video.tusUploadId); // 이전 미완료 업로드는 지운다
    // 여기서 바로 새 ID를 기록해야, 뒤늦게 온 이전 업로드의 훅과 구분된다
    const uploadId = `${video.id}.${newSecret(8)}`;
    const updated = await this.db.run(
      `UPDATE videos SET status = 'UPLOADING', total_bytes = $2, uploaded_bytes = 0, tus_upload_id = $3, updated_at = now(), last_activity_at = now()
       WHERE id = $1 AND status IN ('UPLOAD_PENDING', 'UPLOADING')`,
      [video.id, size, uploadId],
    );
    if (!updated) return reject(409, 'INVALID_STATE', '업로드할 수 없는 상태입니다');
    return { ChangeFileInfo: { ID: uploadId } };
  }

  private async postFinish(videoId: string, uploadId: string, size: number): Promise<void> {
    const sourceKey = RAW_PREFIX + uploadId.split('+', 1)[0];
    const finished = await this.db.tx(async (tx) => {
      const n = await tx.run(
        `UPDATE videos SET status = 'UPLOADED', uploaded_bytes = $3, source_key = $4, updated_at = now(), last_activity_at = now()
         WHERE ${CURRENT_UPLOAD} AND status = 'UPLOADING'`,
        [videoId, uploadId, size, sourceKey],
      );
      if (n) await this.videos.requestTranscode(tx, videoId, sourceKey);
      return n > 0;
    });
    if (finished) this.log.log(`업로드 완료 → 변환 요청: ${videoId}`);
  }

  /** 내부(만료 정리) 요청이거나 본인의 업로드 토큰일 때만 삭제 허용 */
  private async preTerminate(req: HookRequest, videoId: string): Promise<HookResponse> {
    if (isInternal(header(req, INTERNAL_HEADER))) return {};
    const token = bearer(req);
    const claims = token ? await this.tokens.verifyUpload(token) : null;
    if (claims?.vid === videoId) return {};
    return { HTTPResponse: { StatusCode: 403, Body: '삭제 권한이 없습니다' }, RejectTermination: true };
  }
}

/** tusd → api 내부 훅 (Nginx에서 /internal 은 외부에 노출하지 않음) */
@Controller('internal')
export class TusHookController {
  constructor(private readonly service: TusHookService) {}

  @Post('tus-hooks')
  hook(@Body() req: HookRequest): Promise<HookResponse> {
    return this.service.handle(req);
  }
}
