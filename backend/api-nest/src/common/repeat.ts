import { Logger } from '@nestjs/common';

const log = new Logger('repeat');

/** 작업이 끝난 뒤 intervalMs를 쉬고 다시 실행한다 (겹쳐서 돌지 않는다). 돌려주는 함수를 부르면 멈추고, 진행 중인 작업을 기다린다 */
export function repeat(name: string, intervalMs: number, job: () => Promise<void>, initialDelayMs = 0): () => Promise<void> {
  let stopped = false;
  let timer: NodeJS.Timeout;
  let running = Promise.resolve();
  const schedule = (ms: number) => {
    timer = setTimeout(() => {
      running = job()
        .catch((e) => log.warn(`${name} 실패: ${e.message}`))
        .then(() => {
          if (!stopped) schedule(intervalMs);
        });
    }, ms);
  };
  schedule(initialDelayMs);
  return () => {
    stopped = true;
    clearTimeout(timer);
    return running;
  };
}
