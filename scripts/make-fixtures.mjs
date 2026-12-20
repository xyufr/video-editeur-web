// Generates small synthetic media for end-to-end tests with the local ffmpeg (development only; the
// application itself never uses ffmpeg). Files go to tests/fixtures/generated and are not committed.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const out = join(import.meta.dirname, '..', 'tests', 'fixtures', 'generated');
mkdirSync(out, { recursive: true });
const ff = (args, file) => {
  const target = join(out, file);
  if (existsSync(target)) return;
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args, target], { stdio: 'inherit' });
};

// Landscape 1280×720, 30 fps, 6 s, H.264 + AAC (440 Hz tone with 1 s beeps for sync checks).
ff(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=6', '-f', 'lavfi', '-i', "sine=frequency=440:sample_rate=48000:duration=6",
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-g', '30', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart'], 'landscape.mp4');
// Portrait 720×1280 stored with a 90° rotation flag (phone-style): coded 1280×720, displayed 720×1280.
ff(['-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=44100:duration=4',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac'], 'portrait-rotated-src.mp4');
if (!existsSync(join(out, 'portrait-rotated.mp4'))) execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-display_rotation:v:0', '-90', '-i', join(out, 'portrait-rotated-src.mp4'), '-c', 'copy', join(out, 'portrait-rotated.mp4')], { stdio: 'inherit' });
// Native portrait 1080×1920 without rotation metadata.
ff(['-f', 'lavfi', '-i', 'smptebars=size=1080x1920:rate=25:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=3',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac'], 'portrait.mp4');
// WebM VP9 + Opus.
ff(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=550:sample_rate=48000:duration=3',
  '-c:v', 'libvpx-vp9', '-b:v', '500k', '-deadline', 'realtime', '-c:a', 'libopus'], 'clip.webm');
// 120 BPM click track (music), 20 s, MP3-free: AAC in M4A.
ff(['-f', 'lavfi', '-i', "aevalsrc='0.8*sin(2*PI*1000*t)*exp(-60*mod(t,0.5))':s=44100:d=20", '-c:a', 'aac', '-b:a', '128k'], 'music-120bpm.m4a');
// A container/codec browsers cannot decode (MPEG-4 Part 2 in AVI) for the unsupported-codec test.
ff(['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=2', '-c:v', 'mpeg4', '-q:v', '5'], 'unsupported.avi');
// Still image.
ff(['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=1:duration=1', '-frames:v', '1'], 'still.png');

// Synthetic French speech for the (opt-in) local AI test; macOS only (uses the system "say" voices).
if (process.platform === 'darwin' && !existsSync(join(out, 'speech-fr.mp4'))) {
  try {
    const aiff = join(out, 'speech-fr.aiff');
    execFileSync('say', ['-v', 'Jacques', '-o', aiff, "Bonjour à tous. Aujourd'hui, nous allons parler de la ville de Paris. C'est une très belle ville."]);
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x204060:size=640x360:rate=25', '-i', aiff, '-shortest',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', join(out, 'speech-fr.mp4')], { stdio: 'inherit' });
  } catch (e) { console.warn('speech fixture skipped:', e.message); }
}

// More synthetic speech for the Whisper small WebGPU tests (macOS "say" voices): English, Chinese, a portrait
// French video, a 70-second French recording (three 30-second windows: chunk boundaries) and a speech-free clip.
const speech = (voice, text, file, size = '640x360') => {
  if (process.platform !== 'darwin' || existsSync(join(out, file))) return;
  try {
    const aiff = join(out, `${file}.aiff`);
    execFileSync('say', ['-v', voice, '-o', aiff, text]);
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x203040:size=${size}:rate=25`, '-i', aiff, '-shortest',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', join(out, file)], { stdio: 'inherit' });
  } catch (e) { console.warn(`${file} skipped:`, e.message); }
};
speech('Samantha', 'Good morning everyone. Today we are going to visit the museum. It opens at nine o\'clock.', 'speech-en.mp4');
speech('Tingting', '大家好。今天我们去参观博物馆。博物馆九点开门。', 'speech-zh.mp4');
speech('Thomas', 'Bonjour et bienvenue. Cette vidéo est filmée en format vertical.', 'speech-fr-portrait.mp4', '720x1280');
speech('Jacques', [
  'Bonjour à tous et bienvenue dans cette visite de Paris.', 'Nous commençons notre promenade devant la cathédrale Notre-Dame.',
  'Ensuite, nous traversons la Seine pour rejoindre le Quartier latin.', 'À midi, nous déjeunons dans un petit restaurant près du jardin du Luxembourg.',
  'L\'après-midi, nous visitons le musée du Louvre et la pyramide de verre.', 'Le soir, nous montons au sommet de la tour Eiffel pour admirer la ville.',
  'Les billets coûtent vingt-cinq euros pour les adultes.', 'Les enfants de moins de douze ans entrent gratuitement.',
  'N\'oubliez pas de réserver vos places à l\'avance.', 'Merci de votre attention et bonne visite à tous.',
].join(' [[slnc 1200]] '), 'speech-fr-long.mp4');
ff(['-f', 'lavfi', '-i', 'color=c=0x102030:size=640x360:rate=25:duration=8', '-f', 'lavfi', '-i', "aevalsrc='0.3*sin(2*PI*220*t)*sin(2*PI*0.5*t)':s=48000:d=8",
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac'], 'music-only.mp4');

writeFileSync(join(out, 'french.srt'), '1\n00:00:00,500 --> 00:00:02,000\nBonjour à tous\n\n2\n00:00:02,000 --> 00:00:04,500\nUne histoire commence\n');
writeFileSync(join(out, 'chinese.srt'), '1\n00:00:00,500 --> 00:00:02,000\n大家好\n\n2\n00:00:02,000 --> 00:00:04,500\n故事开始了\n');
writeFileSync(join(out, 'english.vtt'), 'WEBVTT\n\n00:00.500 --> 00:02.000\nHello everyone\n\n00:02.000 --> 00:04.500\nA story begins\n');
writeFileSync(join(out, 'invert.cube'), ['TITLE "invert"', 'LUT_3D_SIZE 2', ...[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${1 - r} ${1 - g} ${1 - b}`)))].join('\n') + '\n');
console.log(`fixtures ready in ${out}`);
