// Package ffmpeg 는 ffprobe 분석과 HLS(fMP4) 사다리 인코딩 명령을 만든다.
package ffmpeg

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os/exec"
	"strconv"
	"strings"
)

// Rendition 은 화질 단계 하나다.
type Rendition struct {
	Name         string `json:"name"`
	Height       int    `json:"height"`
	VideoBitrate int    `json:"videoKbps"`
	MaxRate      int    `json:"-"`
	AudioBitrate int    `json:"audioKbps"`
}

// VODLadder 는 docs/backend.md 의 1080/720/480 사다리다.
var VODLadder = []Rendition{
	{Name: "1080p", Height: 1080, VideoBitrate: 5000, MaxRate: 5350, AudioBitrate: 128},
	{Name: "720p", Height: 720, VideoBitrate: 2800, MaxRate: 3000, AudioBitrate: 128},
	{Name: "480p", Height: 480, VideoBitrate: 1400, MaxRate: 1500, AudioBitrate: 96},
}

// LiveLadder 는 개인 서버 CPU를 고려해 720/480 두 단계만 쓴다.
var LiveLadder = []Rendition{
	{Name: "720p", Height: 720, VideoBitrate: 2500, MaxRate: 2700, AudioBitrate: 128},
	{Name: "480p", Height: 480, VideoBitrate: 1200, MaxRate: 1300, AudioBitrate: 96},
}

type Probe struct {
	DurationSec float64
	Height      int
	HasAudio    bool
}

// ProbeFile 은 길이, 세로 해상도, 오디오 유무를 읽는다.
func ProbeFile(ctx context.Context, path string) (Probe, error) {
	out, err := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-print_format", "json",
		"-show_format", "-show_streams", path).Output()
	if err != nil {
		return Probe{}, fmt.Errorf("ffprobe 실패: %w", err)
	}
	var res struct {
		Format  struct{ Duration string } `json:"format"`
		Streams []struct {
			CodecType string `json:"codec_type"`
			Height    int    `json:"height"`
		} `json:"streams"`
	}
	if err := json.Unmarshal(out, &res); err != nil {
		return Probe{}, err
	}
	p := Probe{}
	p.DurationSec, _ = strconv.ParseFloat(res.Format.Duration, 64)
	for _, s := range res.Streams {
		switch s.CodecType {
		case "video":
			if p.Height == 0 {
				p.Height = s.Height
			}
		case "audio":
			p.HasAudio = true
		}
	}
	if p.Height == 0 {
		return p, fmt.Errorf("영상 스트림이 없습니다")
	}
	return p, nil
}

// SelectLadder 는 원본보다 큰 단계를 뺀다 (최소 한 단계는 남김: 가장 낮은 단계).
func SelectLadder(ladder []Rendition, sourceHeight int) []Rendition {
	var out []Rendition
	for _, r := range ladder {
		if r.Height <= sourceHeight {
			out = append(out, r)
		}
	}
	if len(out) == 0 {
		out = []Rendition{ladder[len(ladder)-1]}
	}
	return out
}

// Options 는 HLS 출력 옵션이다.
type Options struct {
	Input       string
	InputArgs   []string
	OutDir      string
	Ladder      []Rendition
	HasAudio    bool
	SegmentSec  int
	Live        bool
	HWAccel     string // none | nvenc | qsv
	Preset      string
	ExtraOutput []string // 라이브 녹화 같은 추가 출력
}

func encoder(hw string) []string {
	switch hw {
	case "nvenc":
		return []string{"h264_nvenc", "-preset", "p4", "-rc", "vbr"}
	case "qsv":
		return []string{"h264_qsv"}
	default:
		return []string{"libx264"}
	}
}

// HLSArgs 는 split → scale → 단계별 인코딩 → fMP4 HLS 명령 인자를 만든다.
func HLSArgs(o Options) []string {
	args := []string{"-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-progress", "pipe:1", "-stats_period", "2"}
	args = append(args, o.InputArgs...)
	args = append(args, "-i", o.Input)

	n := len(o.Ladder)
	var fc strings.Builder
	fmt.Fprintf(&fc, "[0:v:0]split=%d", n)
	for i := range o.Ladder {
		fmt.Fprintf(&fc, "[s%d]", i)
	}
	for i, r := range o.Ladder {
		fmt.Fprintf(&fc, ";[s%d]scale=-2:%d,format=yuv420p[v%d]", i, r.Height, i)
	}
	args = append(args, "-filter_complex", fc.String())

	enc := encoder(o.HWAccel)
	keyframes := fmt.Sprintf("expr:gte(t,n_forced*%d)", o.SegmentSec)
	var streamMap []string
	for i, r := range o.Ladder {
		args = append(args, "-map", fmt.Sprintf("[v%d]", i))
		args = append(args, fmt.Sprintf("-c:v:%d", i), enc[0])
		args = append(args, prefixed(enc[1:], i)...)
		if o.HWAccel == "none" || o.HWAccel == "" {
			args = append(args, fmt.Sprintf("-preset:v:%d", i), o.Preset, fmt.Sprintf("-profile:v:%d", i), "high")
		}
		args = append(args,
			fmt.Sprintf("-b:v:%d", i), fmt.Sprintf("%dk", r.VideoBitrate),
			fmt.Sprintf("-maxrate:v:%d", i), fmt.Sprintf("%dk", r.MaxRate),
			fmt.Sprintf("-bufsize:v:%d", i), fmt.Sprintf("%dk", r.MaxRate*2),
		)
		entry := fmt.Sprintf("v:%d", i)
		if o.HasAudio {
			args = append(args, "-map", "0:a:0", fmt.Sprintf("-c:a:%d", i), "aac", fmt.Sprintf("-b:a:%d", i), fmt.Sprintf("%dk", r.AudioBitrate))
			entry += fmt.Sprintf(",a:%d", i)
		}
		streamMap = append(streamMap, entry+",name:"+r.Name)
	}
	args = append(args, "-force_key_frames", keyframes, "-sc_threshold", "0", "-ac", "2", "-ar", "48000")

	args = append(args,
		"-f", "hls",
		"-hls_time", strconv.Itoa(o.SegmentSec),
		"-hls_segment_type", "fmp4",
		"-hls_fmp4_init_filename", "init.mp4",
		"-hls_segment_filename", o.OutDir+"/%v/seg_%05d.m4s",
		"-master_pl_name", "master.m3u8",
		"-var_stream_map", strings.Join(streamMap, " "),
	)
	if o.Live {
		args = append(args, "-hls_list_size", "6", "-hls_flags", "independent_segments+delete_segments+temp_file")
	} else {
		args = append(args, "-hls_playlist_type", "vod", "-hls_flags", "independent_segments")
	}
	args = append(args, o.OutDir+"/%v/index.m3u8")
	return append(args, o.ExtraOutput...)
}

// prefixed 는 ["-preset","p4"] 같은 인코더 옵션에 스트림 번호를 붙인다.
func prefixed(opts []string, i int) []string {
	out := make([]string, 0, len(opts))
	for j := 0; j < len(opts); j += 2 {
		out = append(out, fmt.Sprintf("%s:v:%d", opts[j], i))
		if j+1 < len(opts) {
			out = append(out, opts[j+1])
		}
	}
	return out
}

// Run 은 ffmpeg를 실행하고 -progress 출력의 out_time(초)을 onProgress로 넘긴다.
func Run(ctx context.Context, args []string, onProgress func(sec float64)) error {
	cmd := exec.CommandContext(ctx, "ffmpeg", args...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	var stderr strings.Builder
	cmd.Stderr = &limitedWriter{w: &stderr, n: 4000}
	if err := cmd.Start(); err != nil {
		return err
	}
	ParseProgress(stdout, onProgress)
	if err := cmd.Wait(); err != nil {
		return fmt.Errorf("ffmpeg 실패: %w: %s", err, strings.TrimSpace(stderr.String()))
	}
	return nil
}

// ParseProgress 는 "out_time_us=123" 줄을 읽어 초 단위로 알린다.
func ParseProgress(r io.Reader, onProgress func(sec float64)) {
	s := bufio.NewScanner(r)
	for s.Scan() {
		k, v, ok := strings.Cut(s.Text(), "=")
		if !ok || (k != "out_time_us" && k != "out_time_ms") || onProgress == nil {
			continue
		}
		if us, err := strconv.ParseInt(v, 10, 64); err == nil && us > 0 {
			onProgress(float64(us) / 1e6) // ffmpeg의 out_time_ms도 실제로는 마이크로초
		}
	}
}

// Thumbnail 은 영상 10% 지점에서 포스터 이미지를 뽑는다.
func Thumbnail(ctx context.Context, input, out string, durationSec float64) error {
	at := fmt.Sprintf("%.2f", durationSec*0.1)
	err := exec.CommandContext(ctx, "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
		"-ss", at, "-i", input, "-frames:v", "1", "-vf", "scale=1280:-2", "-q:v", "3", out).Run()
	if err != nil {
		return fmt.Errorf("썸네일 생성 실패: %w", err)
	}
	return nil
}

type limitedWriter struct {
	w io.Writer
	n int
}

func (l *limitedWriter) Write(p []byte) (int, error) {
	if l.n <= 0 {
		return len(p), nil
	}
	k := min(len(p), l.n)
	l.n -= k
	_, err := l.w.Write(p[:k])
	return len(p), err
}
