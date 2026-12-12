package store

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/dnova13/media-streaming-service/backend/transcoder-go/internal/config"
)

func TestFSContract(t *testing.T) {
	s, err := NewFS(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	contract(t, s)
	if err := s.PutFile(context.Background(), "x", "../escape"); err == nil {
		t.Fatal("루트 밖 경로는 거부해야 한다")
	}
}

// tests/storage-contract/run.sh 가 S3_TEST_ENDPOINT 를 넣어 준다.
func TestS3Contract(t *testing.T) {
	ep := os.Getenv("S3_TEST_ENDPOINT")
	if ep == "" {
		t.Skip("S3_TEST_ENDPOINT 없음")
	}
	s, err := NewS3(config.Config{S3Endpoint: ep, S3Bucket: "media", S3Region: "us-east-1",
		S3AccessKey: os.Getenv("S3_TEST_ACCESS_KEY"), S3SecretKey: os.Getenv("S3_TEST_SECRET_KEY")})
	if err != nil {
		t.Fatal(err)
	}
	contract(t, s)
}

func contract(t *testing.T, s Store) {
	t.Helper()
	ctx := context.Background()
	read := func(key string) (string, bool) {
		p, cleanup, err := s.Fetch(ctx, key, t.TempDir())
		if err != nil {
			return "", false
		}
		defer cleanup()
		b, err := os.ReadFile(p)
		return string(b), err == nil
	}

	dir := t.TempDir()
	for name, body := range map[string]string{"master.m3u8": "m", "720p/index.m3u8": "i", "720p/seg_00000.m4s": "s"} {
		p := filepath.Join(dir, name)
		_ = os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, prefix := range []string{"vod/go1/", "vod/go12/"} {
		if err := s.PutDir(ctx, dir, prefix); err != nil {
			t.Fatal(err)
		}
	}
	if got, _ := read("vod/go1/720p/seg_00000.m4s"); got != "s" {
		t.Fatalf("내용이 다름: %q", got)
	}
	if err := s.PutFile(ctx, filepath.Join(dir, "master.m3u8"), "vod/go1/720p/seg_00000.m4s"); err != nil {
		t.Fatal(err)
	}
	if got, _ := read("vod/go1/720p/seg_00000.m4s"); got != "m" {
		t.Fatalf("덮어쓰기 실패: %q", got)
	}
	if err := s.DeletePrefix(ctx, "vod/go1/"); err != nil {
		t.Fatal(err)
	}
	if _, ok := read("vod/go1/master.m3u8"); ok {
		t.Fatal("prefix 삭제가 안 됨")
	}
	if _, ok := read("vod/go12/master.m3u8"); !ok {
		t.Fatal("이름이 비슷한 다른 영상까지 지워짐")
	}
	if err := s.DeletePrefix(ctx, "vod/none/"); err != nil {
		t.Fatalf("없는 prefix 삭제는 성공해야 한다: %v", err)
	}
}
