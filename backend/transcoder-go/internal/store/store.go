// Package store 는 오브젝트 스토리지 추상화다 (api의 ObjectStorage와 같은 키 규칙).
// fs(A안)와 seaweed(B2안, S3 API) 구현을 STORAGE_BACKEND로 고른다.
package store

import (
	"context"
	"fmt"
	"io"
	"mime"
	"os"
	"path/filepath"
	"strings"

	"github.com/dnova13/media-streaming-service/backend/transcoder-go/internal/config"
)

type Store interface {
	// Fetch 는 key를 로컬 파일로 받아 경로를 돌려준다. cleanup은 임시 파일을 지운다.
	Fetch(ctx context.Context, key, workDir string) (path string, cleanup func(), err error)
	// PutDir 는 로컬 디렉터리 전체를 prefix 아래에 올린다.
	PutDir(ctx context.Context, dir, prefix string) error
	PutFile(ctx context.Context, path, key string) error
	DeletePrefix(ctx context.Context, prefix string) error
}

func New(cfg config.Config) (Store, error) {
	switch cfg.StorageBackend {
	case "fs":
		return NewFS(cfg.FSRoot)
	case "seaweed", "s3":
		return NewS3(cfg)
	default:
		return nil, fmt.Errorf("알 수 없는 STORAGE_BACKEND: %s", cfg.StorageBackend)
	}
}

// ContentType 은 HLS 파일 확장자로 MIME 타입을 정한다.
func ContentType(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".m3u8":
		return "application/vnd.apple.mpegurl"
	case ".m4s":
		return "video/iso.segment"
	case ".mp4":
		return "video/mp4"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".vtt":
		return "text/vtt"
	}
	if t := mime.TypeByExtension(filepath.Ext(name)); t != "" {
		return t
	}
	return "application/octet-stream"
}

// walkFiles 는 dir 안의 파일을 (상대 경로, 절대 경로)로 돌려준다.
// 재생 목록(.m3u8)은 마지막에 둬서, 목록이 보일 때 세그먼트는 이미 있게 한다.
func walkFiles(dir string) ([][2]string, error) {
	var media, playlists [][2]string
	err := filepath.WalkDir(dir, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, _ := filepath.Rel(dir, p)
		entry := [2]string{filepath.ToSlash(rel), p}
		if strings.HasSuffix(p, ".m3u8") {
			playlists = append(playlists, entry)
		} else {
			media = append(media, entry)
		}
		return nil
	})
	// master.m3u8 는 맨 마지막
	for i, e := range playlists {
		if e[0] == "master.m3u8" {
			playlists = append(append(playlists[:i:i], playlists[i+1:]...), e)
			break
		}
	}
	return append(media, playlists...), err
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	tmp := dst + ".tmp"
	out, err := os.Create(tmp)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, dst)
}
