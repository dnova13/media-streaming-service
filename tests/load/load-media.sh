#!/usr/bin/env bash
# media/vod 를 실행 중인 스택의 스토리지로 복사한다. 사용: ./load-media.sh fs|seaweed
set -euo pipefail
cd "$(dirname "$0")"
case "${1:-}" in
  fs)
    docker run --rm -v "$PWD/media/vod":/src:ro -v mss_storage-data:/dst busybox:1.37 sh -c 'mkdir -p /dst/vod && cp -r /src/. /dst/vod/' ;;
  seaweed)
    docker run --rm --network mss_internal -v "$PWD/media/vod":/vod:ro --entrypoint weed chrislusf/seaweedfs:3.97 \
      filer.copy -c 8 /vod http://seaweedfs:8888/buckets/media/ ;;
  *) echo "사용: $0 fs|seaweed"; exit 1 ;;
esac
