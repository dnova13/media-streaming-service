#!/usr/bin/env bash
# 전체 스택을 따로 띄워 구현 조합마다 같은 테스트를 돌린다. 데이터를 유지한 채 구현을 바꾸므로 전환도 함께 검사한다.
#   ./run.sh                                   Spring+Go → NestJS+Node → Spring+Go
#   ./run.sh nest:node                         한 조합만
# KEEP=1 이면 끝난 뒤 스택을 남겨 둔다.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
work="$(mktemp -d)"
combos=("$@")
[ $# -eq 0 ] && combos=(spring:go nest:node spring:go)

sed -e "s|^DATA_DIR=.*|DATA_DIR=$work/data|" -e 's/^HTTP_PORT=.*/HTTP_PORT=8090/' -e 's/^RTMP_PORT=.*/RTMP_PORT=1936/' \
  -e '/^API_SERVER=/d' -e '/^TRANSCODER=/d' "$root/infra/.env.example" > "$work/env"
export COMPOSE_PROJECT_NAME=mss-api-conformance COMPOSE_FILE="$root/infra/docker-compose.yml" COMPOSE_ENV_FILES="$work/env"
export BASE_URL=http://127.0.0.1:8090 STATE_FILE="$work/state.json"

cleanup() {
  [ "${KEEP:-}" = 1 ] && { echo "남겨 둔 스택: $BASE_URL ($work)"; return; }
  API_SERVER=spring TRANSCODER=go docker compose down -v --remove-orphans >/dev/null 2>&1 || true
  docker run --rm -v "$work:/w" busybox:1.37 rm -rf /w/data # 컨테이너 사용자가 만든 파일이라 컨테이너에서 지운다
  rm -rf "$work"
}
trap cleanup EXIT

for combo in "${combos[@]}"; do
  export API_SERVER="${combo%%:*}" TRANSCODER="${combo##*:}"
  echo "== $API_SERVER + $TRANSCODER"
  docker compose up -d --build --quiet-pull
  for i in $(seq 1 90); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q api)")" = healthy ] && curl -fs "$BASE_URL/api/lives" >/dev/null && break
    [ "$i" = 90 ] && { echo "api 준비 실패"; docker compose logs --tail 50 api; exit 1; }
    sleep 2
  done
  node --test --test-concurrency=1 "$here/conformance.test.mjs" || { docker compose logs --tail 40 api transcoder live-transcoder; exit 1; }
done
