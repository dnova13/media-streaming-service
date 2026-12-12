package ffmpeg

import (
	"strings"
	"testing"
)

func TestSelectLadder(t *testing.T) {
	if got := SelectLadder(VODLadder, 720); len(got) != 2 || got[0].Name != "720p" {
		t.Fatalf("720 원본: %+v", got)
	}
	if got := SelectLadder(VODLadder, 360); len(got) != 1 || got[0].Name != "480p" {
		t.Fatalf("360 원본: 최소 한 단계는 남아야 함 %+v", got)
	}
}

func TestHLSArgs(t *testing.T) {
	args := strings.Join(HLSArgs(Options{
		Input: "in.mp4", OutDir: "/out", Ladder: VODLadder[1:], HasAudio: true,
		SegmentSec: 4, HWAccel: "none", Preset: "veryfast",
	}), " ")
	for _, want := range []string{
		"split=2[s0][s1]",
		"v:0,a:0,name:720p v:1,a:1,name:480p",
		"-hls_playlist_type vod",
		"-hls_segment_type fmp4",
		"/out/%v/index.m3u8",
	} {
		if !strings.Contains(args, want) {
			t.Errorf("인자에 %q 없음: %s", want, args)
		}
	}
}

func TestParseProgress(t *testing.T) {
	var last float64
	ParseProgress(strings.NewReader("frame=10\nout_time_us=2500000\nprogress=continue\n"), func(s float64) { last = s })
	if last != 2.5 {
		t.Fatalf("진행 시간 %v", last)
	}
}
