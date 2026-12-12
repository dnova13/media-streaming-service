#!/usr/bin/env bash
# 테스트 데이터 생성. 사용: ./gen-media.sh [길이(초), 기본 600] [더미 파일 수, 기본 0]
#   media/vod/bench1, bench2 : 화질 3단계 HLS (현재 스택의 스토리지로 load-media.sh 로 올린다)
#   media/upload.bin         : 1GB 업로드 테스트용
set -euo pipefail
cd "$(dirname "$0")"
dur="${1:-600}"; files="${2:-0}"
for v in bench1 bench2; do
  out="media/vod/$v"; mkdir -p "$out"/{1080p,720p,480p}
  ffmpeg -hide_banner -loglevel error -stats -y \
    -f lavfi -i "testsrc2=size=1920x1080:rate=30,noise=alls=20:allf=t" -f lavfi -i "sine=frequency=440" -t "$dur" \
    -filter_complex "[0:v]split=3[a][b][c];[a]format=yuv420p[v0];[b]scale=-2:720,format=yuv420p[v1];[c]scale=-2:480,format=yuv420p[v2]" \
    -map "[v0]" -map "[v1]" -map "[v2]" -map 1:a -map 1:a -map 1:a -c:v libx264 -preset veryfast -c:a aac -b:a 128k \
    -b:v:0 5000k -maxrate:v:0 5350k -bufsize:v:0 10700k -b:v:1 2800k -maxrate:v:1 3000k -bufsize:v:1 6000k \
    -b:v:2 1400k -maxrate:v:2 1500k -bufsize:v:2 3000k -force_key_frames "expr:gte(t,n_forced*4)" \
    -f hls -hls_time 4 -hls_playlist_type vod -hls_segment_type fmp4 -hls_segment_filename "$out/%v/seg_%05d.m4s" \
    -master_pl_name master.m3u8 -var_stream_map "v:0,a:0,name:1080p v:1,a:1,name:720p v:2,a:2,name:480p" "$out/%v/index.m3u8"
done
[ -f media/upload.bin ] || dd if=/dev/urandom of=media/upload.bin bs=1048576 count=1024 2>/dev/null
if [ "$files" -gt 0 ]; then
  python3 - "$files" <<'PY'
import os, sys
for i in range(int(sys.argv[1])):
    d = f"media/vod/small/{i // 1000:03d}"
    if i % 1000 == 0: os.makedirs(d, exist_ok=True)
    with open(f"{d}/{i}.m4s", "wb") as f: f.write(os.urandom(16384))
PY
fi
du -sh media/*
