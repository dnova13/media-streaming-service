import { Injectable, Logger } from '@nestjs/common';
import { config } from '../config';

export const INTERNAL_HEADER = 'X-Internal-Token';

/** tusd 내부 주소로 업로드 삭제(tus Termination) 요청 */
@Injectable()
export class TusdClient {
  private readonly log = new Logger(TusdClient.name);
  private readonly base = `${config.upload.tusdInternalUrl.replace(/\/+$/, '')}/`;

  /** 성공했거나 이미 없으면 true */
  async terminate(tusUploadId: string): Promise<boolean> {
    try {
      const res = await fetch(this.base + encodeURIComponent(tusUploadId), {
        method: 'DELETE',
        headers: { 'Tus-Resumable': '1.0.0', [INTERNAL_HEADER]: config.internalToken },
        // tusd는 방금 끝난 전송의 잠금을 못 얻으면 20초까지 기다린다.
        // 업로드 시작 훅(제한 15초) 안에서도 부르므로 그보다 짧게 끊는다. 남은 파일은 raw/{videoId} 정리 때 함께 지워진다
        signal: AbortSignal.timeout(10_000),
      });
      return res.ok || res.status === 404;
    } catch (e) {
      this.log.warn(`tusd 업로드 삭제 실패 ${tusUploadId}: ${(e as Error).message}`);
      return false;
    }
  }
}
