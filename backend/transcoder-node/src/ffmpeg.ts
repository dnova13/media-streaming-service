/** ffprobe 분석, HLS(fMP4) 사다리 인코딩 명령, FFmpeg 실행 */
import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** 화질 단계 하나 */
export interface Rendition {
  name: string;
  height: number;
  videoKbps: number;
  maxKbps: number;
  audioKbps: number;
}

/** docs/backend.md 의 1080/720/480 사다리 */
export const VOD_LADDER: Rendition[] = [
  { name: '1080p', height: 1080, videoKbps: 5000, maxKbps: 5350, audioKbps: 128 },
  { name: '720p', height: 720, videoKbps: 2800, maxKbps: 3000, audioKbps: 128 },
  { name: '480p', height: 480, videoKbps: 1400, maxKbps: 1500, audioKbps: 96 },
];

/** 개인 서버 CPU를 고려해 720/480 두 단계만 쓴다 */
export const LIVE_LADDER: Rendition[] = [
  { name: '720p', height: 720, videoKbps: 2500, maxKbps: 2700, audioKbps: 128 },
  { name: '480p', height: 480, videoKbps: 1200, maxKbps: 1300, audioKbps: 96 },
];

/** 원본보다 큰 단계를 뺀다 (최소 한 단계는 남김: 가장 낮은 단계) */
export function selectLadder(ladder: Rendition[], sourceHeight: number): Rendition[] {
  const fit = ladder.filter((r) => r.height <= sourceHeight);
  return fit.length ? fit : ladder.slice(-1);
}

export interface Probe {
  durationSec: number;
  height: number;
  hasAudio: boolean;
}

/** 길이, 세로 해상도, 오디오 유무를 읽는다 */
export async function probeFile(path: string, signal?: AbortSignal): Promise<Probe> {
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path], {
    signal,
    maxBuffer: 16 * 1024 * 1024,
  });
  const res = JSON.parse(stdout) as { format?: { duration?: string }; streams?: { codec_type?: string; height?: number }[] };
  const height = res.streams?.find((s) => s.codec_type === 'video' && s.height)?.height;
  if (!height) throw new Error('영상 스트림이 없습니다');
  return {
    durationSec: Number(res.format?.duration) || 0,
    height,
    hasAudio: !!res.streams?.some((s) => s.codec_type === 'audio'),
  };
}

export interface HlsOptions {
  input: string;
  inputArgs?: string[];
  outDir: string;
  ladder: Rendition[];
  hasAudio: boolean;
  segmentSec: number;
  live?: boolean;
  hwaccel: string;
  preset: string;
  /** 라이브 녹화 같은 추가 출력 */
  extraOutput?: string[];
}

/** 인코더 이름과 [옵션, 값] 목록 */
function encoder(hwaccel: string): { codec: string; options: [string, string][] } {
  switch (hwaccel) {
    case 'nvenc':
      return { codec: 'h264_nvenc', options: [['-preset', 'p4'], ['-rc', 'vbr']] };
    case 'qsv':
      return { codec: 'h264_qsv', options: [] };
    default:
      return { codec: 'libx264', options: [] };
  }
}

/** split → scale → 단계별 인코딩 → fMP4 HLS 명령 인자를 만든다 */
export function hlsArgs(o: HlsOptions): string[] {
  const args = ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', '-progress', 'pipe:1', '-stats_period', '2'];
  args.push(...(o.inputArgs ?? []), '-i', o.input);

  const split = `[0:v:0]split=${o.ladder.length}${o.ladder.map((_, i) => `[s${i}]`).join('')}`;
  const scales = o.ladder.map((r, i) => `[s${i}]scale=-2:${r.height},format=yuv420p[v${i}]`);
  args.push('-filter_complex', [split, ...scales].join(';'));

  const { codec, options } = encoder(o.hwaccel);
  const software = codec === 'libx264';
  const streamMap: string[] = [];
  o.ladder.forEach((r, i) => {
    args.push('-map', `[v${i}]`, `-c:v:${i}`, codec);
    for (const [key, value] of options) args.push(`${key}:v:${i}`, value);
    if (software) args.push(`-preset:v:${i}`, o.preset, `-profile:v:${i}`, 'high');
    args.push(`-b:v:${i}`, `${r.videoKbps}k`, `-maxrate:v:${i}`, `${r.maxKbps}k`, `-bufsize:v:${i}`, `${r.maxKbps * 2}k`);
    let entry = `v:${i}`;
    if (o.hasAudio) {
      args.push('-map', '0:a:0', `-c:a:${i}`, 'aac', `-b:a:${i}`, `${r.audioKbps}k`);
      entry += `,a:${i}`;
    }
    streamMap.push(`${entry},name:${r.name}`);
  });
  args.push('-force_key_frames', `expr:gte(t,n_forced*${o.segmentSec})`, '-sc_threshold', '0', '-ac', '2', '-ar', '48000');

  args.push(
    '-f', 'hls',
    '-hls_time', String(o.segmentSec),
    '-hls_segment_type', 'fmp4',
    '-hls_fmp4_init_filename', 'init.mp4',
    '-hls_segment_filename', `${o.outDir}/%v/seg_%05d.m4s`,
    '-master_pl_name', 'master.m3u8',
    '-var_stream_map', streamMap.join(' '),
  );
  if (o.live) args.push('-hls_list_size', '6', '-hls_flags', 'independent_segments+delete_segments+temp_file');
  else args.push('-hls_playlist_type', 'vod', '-hls_flags', 'independent_segments');
  args.push(`${o.outDir}/%v/index.m3u8`, ...(o.extraOutput ?? []));
  return args;
}

/** FFmpeg를 실행하고 진행된 시간(초)을 onProgress로 넘긴다. signal이 취소되면 FFmpeg도 끝낸다 */
export async function runFfmpeg(args: string[], onProgress: (sec: number) => void, signal?: AbortSignal): Promise<void> {
  const child = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL' });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (s: string) => {
    if (stderr.length < 4000) stderr = (stderr + s).slice(0, 4000);
  });
  const exited = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, sig) => (code === 0 ? resolve() : reject(new Error(`ffmpeg 실패 (${sig ?? code}): ${stderr.trim()}`))));
  });
  await Promise.all([exited, parseProgress(child.stdout, onProgress)]);
}

/** "out_time_us=123" 줄을 읽어 초 단위로 알린다 */
export async function parseProgress(stream: Readable, onProgress: (sec: number) => void): Promise<void> {
  for await (const line of createInterface({ input: stream })) {
    const us = /^out_time_[um]s=(\d+)$/.exec(line)?.[1]; // ffmpeg의 out_time_ms도 실제로는 마이크로초
    if (us && Number(us) > 0) onProgress(Number(us) / 1e6);
  }
}

/** 영상 10% 지점에서 포스터 이미지를 뽑는다 */
export async function thumbnail(input: string, out: string, durationSec: number, signal?: AbortSignal): Promise<void> {
  const at = (durationSec * 0.1).toFixed(2);
  await exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', at, '-i', input, '-frames:v', '1', '-vf', 'scale=1280:-2', '-q:v', '3', out], { signal });
}
