// Package config 는 환경 변수(.env 포함)에서 설정을 읽는다.
package config

import (
	"bufio"
	"os"
	"strconv"
	"strings"
)

type Config struct {
	Mode         string // vod | live
	NatsURL      string
	NatsUser     string
	NatsPassword string

	StorageBackend string // fs | seaweed
	FSRoot         string
	S3Endpoint     string
	S3Bucket       string
	S3Region       string
	S3AccessKey    string
	S3SecretKey    string

	WorkDir     string // 임시 작업 디렉터리
	LiveDir     string // 라이브 HLS 출력 (Nginx가 로컬 디스크에서 직접 서빙)
	IngestURL   string // rtmp://ingest:1935
	HWAccel     string // none | nvenc | qsv
	Concurrency int
	Preset      string
}

func Load() Config {
	loadDotEnv(".env")
	return Config{
		Mode:           get("MODE", "vod"),
		NatsURL:        get("NATS_URL", "nats://localhost:4222"),
		NatsUser:       get("NATS_USER", ""),
		NatsPassword:   get("NATS_PASSWORD", ""),
		StorageBackend: get("STORAGE_BACKEND", "fs"),
		FSRoot:         get("STORAGE_FS_ROOT", "../../infra/data/storage"),
		S3Endpoint:     get("S3_ENDPOINT", "http://localhost:8333"),
		S3Bucket:       get("S3_BUCKET", "media"),
		S3Region:       get("S3_REGION", "us-east-1"),
		S3AccessKey:    get("S3_ACCESS_KEY", ""),
		S3SecretKey:    get("S3_SECRET_KEY", ""),
		WorkDir:        get("WORK_DIR", os.TempDir()+"/mss-transcoder"),
		LiveDir:        get("LIVE_DIR", "../../infra/data/live"),
		IngestURL:      get("INGEST_URL", "rtmp://localhost:1935"),
		HWAccel:        get("FFMPEG_HWACCEL", "none"),
		Concurrency:    getInt("CONCURRENCY", 1),
		Preset:         get("FFMPEG_PRESET", "veryfast"),
	}
}

func get(key, def string) string {
	if v, ok := os.LookupEnv(key); ok && v != "" {
		return v
	}
	return def
}

func getInt(key string, def int) int {
	if n, err := strconv.Atoi(get(key, "")); err == nil && n > 0 {
		return n
	}
	return def
}

func loadDotEnv(path string) {
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()
	s := bufio.NewScanner(f)
	for s.Scan() {
		line := strings.TrimSpace(s.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k, v = strings.TrimSpace(k), strings.Trim(strings.TrimSpace(v), `"'`)
		if _, exists := os.LookupEnv(k); !exists {
			_ = os.Setenv(k, v)
		}
	}
}
