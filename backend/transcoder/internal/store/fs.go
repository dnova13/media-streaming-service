package store

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// FS 는 A안: 로컬 디스크(Nginx가 같은 디렉터리를 직접 서빙).
type FS struct{ root string }

func NewFS(root string) (*FS, error) {
	abs, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(abs, 0o755); err != nil {
		return nil, err
	}
	return &FS{root: abs}, nil
}

func (s *FS) resolve(key string) (string, error) {
	p := filepath.Join(s.root, filepath.FromSlash(key))
	if p != s.root && !strings.HasPrefix(p, s.root+string(os.PathSeparator)) {
		return "", fmt.Errorf("잘못된 키: %s", key)
	}
	return p, nil
}

// Fetch: 파일시스템은 복사 없이 원본 경로를 그대로 쓴다.
func (s *FS) Fetch(_ context.Context, key, _ string) (string, func(), error) {
	p, err := s.resolve(key)
	if err != nil {
		return "", nil, err
	}
	if _, err := os.Stat(p); err != nil {
		return "", nil, err
	}
	return p, func() {}, nil
}

func (s *FS) PutDir(_ context.Context, dir, prefix string) error {
	files, err := walkFiles(dir)
	if err != nil {
		return err
	}
	for _, f := range files {
		dst, err := s.resolve(strings.TrimSuffix(prefix, "/") + "/" + f[0])
		if err != nil {
			return err
		}
		if err := copyFile(f[1], dst); err != nil {
			return err
		}
	}
	return nil
}

func (s *FS) PutFile(_ context.Context, path, key string) error {
	dst, err := s.resolve(key)
	if err != nil {
		return err
	}
	return copyFile(path, dst)
}

func (s *FS) DeletePrefix(_ context.Context, prefix string) error {
	p, err := s.resolve(strings.TrimSuffix(prefix, "/"))
	if err != nil || p == s.root {
		return fmt.Errorf("잘못된 prefix: %s", prefix)
	}
	return os.RemoveAll(p)
}
