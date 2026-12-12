// Package config 는 환경 변수(.env 포함)에서 설정을 읽는다.
package config

import (
	"bufio"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Port           string
	NatsURL        string
	NatsUser       string
	NatsPassword   string
	ValkeyAddr     string
	ValkeyPassword string
	JWKSURL        string
	JWTIssuer      string
	AllowedOrigins []string
	BatchInterval  time.Duration
	InstanceID     string
}

// Load 는 현재 디렉터리의 .env를 먼저 읽고(이미 있는 환경 변수는 덮어쓰지 않음) 설정을 만든다.
func Load() Config {
	loadDotEnv(".env")
	host, _ := os.Hostname()
	return Config{
		Port:           get("PORT", "8080"),
		NatsURL:        get("NATS_URL", "nats://localhost:4222"),
		NatsUser:       get("NATS_USER", ""),
		NatsPassword:   get("NATS_PASSWORD", ""),
		ValkeyAddr:     get("VALKEY_ADDR", "localhost:6379"),
		ValkeyPassword: get("VALKEY_PASSWORD", ""),
		JWKSURL:        get("JWKS_URL", "http://localhost:8080/api/.well-known/jwks.json"),
		JWTIssuer:      get("JWT_ISSUER", "mss-api"),
		AllowedOrigins: strings.Split(get("ALLOWED_ORIGINS", "*"), ","),
		BatchInterval:  time.Duration(getInt("BATCH_INTERVAL_MS", 150)) * time.Millisecond,
		InstanceID:     get("INSTANCE_ID", "chat-go-"+host),
	}
}

func get(key, def string) string {
	if v, ok := os.LookupEnv(key); ok && v != "" {
		return v
	}
	return def
}

func getInt(key string, def int) int {
	if n, err := strconv.Atoi(get(key, "")); err == nil {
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
