package store

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
	"golang.org/x/sync/errgroup"

	"github.com/dnova13/media-streaming-service/backend/transcoder-go/internal/config"
)

// S3 는 B2안: SeaweedFS S3 게이트웨이 (path-style).
type S3 struct {
	c      *minio.Client
	bucket string
}

func NewS3(cfg config.Config) (*S3, error) {
	endpoint := strings.TrimPrefix(strings.TrimPrefix(cfg.S3Endpoint, "http://"), "https://")
	c, err := minio.New(endpoint, &minio.Options{
		Creds:        credentials.NewStaticV4(cfg.S3AccessKey, cfg.S3SecretKey, ""),
		Secure:       strings.HasPrefix(cfg.S3Endpoint, "https://"),
		Region:       cfg.S3Region,
		BucketLookup: minio.BucketLookupPath,
	})
	if err != nil {
		return nil, err
	}
	return &S3{c: c, bucket: cfg.S3Bucket}, nil
}

func (s *S3) Fetch(ctx context.Context, key, workDir string) (string, func(), error) {
	if err := os.MkdirAll(workDir, 0o755); err != nil {
		return "", nil, err
	}
	f, err := os.CreateTemp(workDir, "src-*")
	if err != nil {
		return "", nil, err
	}
	cleanup := func() { _ = os.Remove(f.Name()) }
	obj, err := s.c.GetObject(ctx, s.bucket, key, minio.GetObjectOptions{})
	if err != nil {
		f.Close()
		cleanup()
		return "", nil, err
	}
	defer obj.Close()
	if _, err := io.Copy(f, obj); err != nil {
		f.Close()
		cleanup()
		return "", nil, err
	}
	return f.Name(), cleanup, f.Close()
}

func (s *S3) PutDir(ctx context.Context, dir, prefix string) error {
	files, err := walkFiles(dir)
	if err != nil {
		return err
	}
	// 재생 목록 앞의 미디어 파일은 병렬로 올리고, 재생 목록은 순서대로 마지막에 올린다
	split := len(files)
	for i, f := range files {
		if strings.HasSuffix(f[0], ".m3u8") {
			split = i
			break
		}
	}
	g, gctx := errgroup.WithContext(ctx)
	g.SetLimit(8)
	for _, f := range files[:split] {
		g.Go(func() error { return s.PutFile(gctx, f[1], strings.TrimSuffix(prefix, "/")+"/"+f[0]) })
	}
	if err := g.Wait(); err != nil {
		return err
	}
	for _, f := range files[split:] {
		if err := s.PutFile(ctx, f[1], strings.TrimSuffix(prefix, "/")+"/"+f[0]); err != nil {
			return err
		}
	}
	return nil
}

func (s *S3) PutFile(ctx context.Context, path, key string) error {
	_, err := s.c.FPutObject(ctx, s.bucket, key, path, minio.PutObjectOptions{ContentType: ContentType(filepath.Base(path))})
	return err
}

func (s *S3) DeletePrefix(ctx context.Context, prefix string) error {
	objs := s.c.ListObjects(ctx, s.bucket, minio.ListObjectsOptions{Prefix: prefix, Recursive: true})
	for res := range s.c.RemoveObjects(ctx, s.bucket, objs, minio.RemoveObjectsOptions{}) {
		if res.Err != nil {
			return res.Err
		}
	}
	return nil
}
