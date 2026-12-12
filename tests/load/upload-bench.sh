#!/usr/bin/env bash
# 1GB tus 업로드 시간, 이어 올리기, 삭제 확인. 먼저 infra/.env 의 TUSD_HOOKS_URL 을 비우고 tusd를 다시 띄운다.
# 사용: ./upload-bench.sh [BASE]
set -euo pipefail
cd "$(dirname "$0")"
base="${1:-http://localhost:8088}"; f=media/upload.bin
size=$(wc -c < "$f" | tr -d ' '); half=$((size / 2)); t=(-H "Tus-Resumable: 1.0.0")
url=$(curl -sS -D - -o /dev/null -X POST "$base/upload/" "${t[@]}" -H "Upload-Length: $size" | tr -d '\r' | awk 'tolower($1)=="location:"{print $2}')
[ -n "$url" ] || { echo "업로드 생성 실패 (훅이 켜져 있는지 확인)"; exit 1; }
patch() { curl -sS -o /dev/null -w "$1: %{http_code} %{time_total}s %{speed_upload}B/s\n" -X PATCH "${t[@]}" -H "Upload-Offset: $2" -H "Content-Type: application/offset+octet-stream" -T - "$url"; }
head -c "$half" "$f" | patch "앞 절반" 0
offset=$(curl -sS -I "${t[@]}" "$url" | tr -d '\r' | awk 'tolower($1)=="upload-offset:"{print $2}')
echo "이어 올릴 위치: $offset"
tail -c +"$((offset + 1))" "$f" | patch "나머지" "$offset"
curl -sS -o /dev/null -w "삭제: %{http_code} %{time_total}s\n" -X DELETE "${t[@]}" "$url"
curl -sS -o /dev/null -w "삭제 확인(404/410): %{http_code}\n" -I "${t[@]}" "$url"
