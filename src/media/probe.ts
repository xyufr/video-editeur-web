// Media inspection with Mediabunny. Files are read through `BlobSource`, which fetches byte ranges on demand,
// so a multi-gigabyte file is never loaded into memory. Nothing leaves the device.
import { ALL_FORMATS, BlobSource, Input, type InputAudioTrack, type InputVideoTrack } from 'mediabunny';

export type MediaKind = 'video' | 'audio' | 'image' | 'subtitle' | 'lut' | 'project';

export interface MediaInfo {
  kind: MediaKind;
  /** Duration in ms (images: 0). */
  duration: number;
  width?: number;
  height?: number;
  /** Display rotation in degrees (0/90/180/270), already applied to width/height. */
  rotation?: number;
  fps?: number;
  videoCodec?: string;
  audioCodec?: string;
  /** Whether this browser can decode the tracks (WebCodecs). */
  canDecodeVideo?: boolean;
  canDecodeAudio?: boolean;
  sampleRate?: number;
  channels?: number;
  hdr?: boolean;
  /** Average video bitrate (bits/s), when known. */
  videoBitrate?: number;
  container?: string;
  hasVideo: boolean;
  hasAudio: boolean;
}

const IMAGE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
const SUBTITLE = /\.(srt|vtt)$/i;

export function kindFromName(name: string, type = ''): MediaKind | undefined {
  if (SUBTITLE.test(name)) return 'subtitle';
  if (/\.cube$/i.test(name)) return 'lut';
  if (/\.(frzh|json)$/i.test(name)) return 'project';
  if (type.startsWith('image/') || IMAGE.test(name)) return 'image';
  if (type.startsWith('audio/') || /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|weba)$/i.test(name)) return 'audio';
  if (type.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv|avi|ts|mts|m2ts|3gp)$/i.test(name)) return 'video';
  return undefined;
}

export function openInput(file: Blob): Input {
  return new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
}

export async function probeImage(file: Blob): Promise<MediaInfo> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const info: MediaInfo = { kind: 'image', duration: 0, width: bitmap.width, height: bitmap.height, hasVideo: true, hasAudio: false, canDecodeVideo: true };
  bitmap.close();
  return info;
}

export async function probeTracks(input: Input): Promise<{ video: InputVideoTrack | null; audio: InputAudioTrack | null }> {
  const [video, audio] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
  return { video, audio };
}

export async function probeMedia(file: File): Promise<MediaInfo> {
  const kind = kindFromName(file.name, file.type);
  if (kind === 'image') return probeImage(file);
  if (kind === 'subtitle' || kind === 'lut' || kind === 'project') return { kind, duration: 0, hasVideo: false, hasAudio: false };
  const input = openInput(file);
  try {
    if (!(await input.canRead())) throw new Error('unsupported-container');
    const { video, audio } = await probeTracks(input);
    if (!video && !audio) throw new Error('no-tracks');
    const duration = Math.max(0, Math.round((await input.computeDuration()) * 1000));
    const info: MediaInfo = {
      kind: video ? 'video' : 'audio', duration, hasVideo: !!video, hasAudio: !!audio,
      container: (await input.getFormat()).name,
    };
    if (video) {
      info.width = await video.getDisplayWidth();
      info.height = await video.getDisplayHeight();
      info.rotation = await video.getRotation();
      info.videoCodec = (await video.getCodec()) ?? undefined;
      info.canDecodeVideo = await video.canDecode().catch(() => false);
      info.hdr = await video.hasHighDynamicRange().catch(() => false);
      const stats = await video.computePacketStats(120).catch(() => undefined);
      if (stats) { info.fps = stats.averagePacketRate; info.videoBitrate = stats.averageBitrate; }
    }
    if (audio) {
      info.audioCodec = (await audio.getCodec()) ?? undefined;
      info.canDecodeAudio = await audio.canDecode().catch(() => false);
      info.sampleRate = await audio.getSampleRate();
      info.channels = await audio.getNumberOfChannels();
    }
    return info;
  } finally {
    input.dispose();
  }
}
