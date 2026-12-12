#!/usr/bin/env bash
# api-spring(Kotlin), api-nest(TS), transcoder-go, transcoder-node(TS)의 fs / SeaweedFS 구현이 같은 동작을 하는지 검사한다.
set -euo pipefail
cd "$(dirname "$0")"
root="$(cd ../.. && pwd)"
trap 'docker compose down -v >/dev/null 2>&1' EXIT
docker compose up -d
for i in $(seq 1 60); do
  docker compose exec -T seaweedfs sh -c 'echo "s3.bucket.create -name media" | weed shell' >/dev/null 2>&1 || true
  docker compose exec -T seaweedfs sh -c 'echo "s3.bucket.list" | weed shell' 2>/dev/null | grep -qw media && break
  [ "$i" = 60 ] && { echo "SeaweedFS 준비 실패"; docker compose logs | tail -20; exit 1; }
  sleep 1
done

echo "== api-spring (Kotlin)"
export S3_TEST_ENDPOINT=http://127.0.0.1:18333 S3_TEST_ACCESS_KEY=test S3_TEST_SECRET_KEY=test-secret
(cd "$root/backend/api-spring" && ./gradlew --no-daemon test --rerun --tests '*StorageContractTest')

echo "== transcoder-go (Go)"
if command -v go >/dev/null; then
  (cd "$root/backend/transcoder-go" && GOWORK=off go test -count=1 -v ./internal/store/)
else
  docker run --rm --network mss-storage-contract_default -v "$root/backend/transcoder-go":/src -w /src \
    -e GOWORK=off -e S3_TEST_ENDPOINT=http://seaweedfs:8333 -e S3_TEST_ACCESS_KEY -e S3_TEST_SECRET_KEY \
    -v mss-gomod:/go/pkg/mod golang:1.26 go test -count=1 -v ./internal/store/
fi
for dir in api-nest transcoder-node; do
  echo "== $dir (TypeScript)"
  (cd "$root/backend/$dir" && { [ -d node_modules ] || npm ci; } && npm test)
done
