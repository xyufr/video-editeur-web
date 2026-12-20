// Port of SubtitleCore/ColorLook.swift: built-in looks generated in code and `.cube` (3D/1D) parsing.
// Values are gamma-encoded Rec.709 / sRGB in 0…1. Data layout: RGBA floats, red fastest, then green, then blue.
import type { BuiltInLook } from './types';
import { invalid } from './util';

export const BUILT_IN_LOOKS: readonly BuiltInLook[] = ['aiPolish', 'logRestore', 'tealOrange', 'warmFilm', 'coolBlue', 'vivid', 'fadedMatte', 'blackWhite'];
export const LOOK_TITLE_KEYS: Record<BuiltInLook, string> = {
  aiPolish: 'AI 视频润色', logRestore: '平淡/Log 素材还原（航拍）', tealOrange: '青橙电影', warmFilm: '暖调胶片',
  coolBlue: '清冷蓝调', vivid: '鲜艳', fadedMatte: '褪色哑光', blackWhite: '黑白',
};

type V3 = [number, number, number];
const luma = (c: V3) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const saturate = (c: V3, amount: number): V3 => { const l = luma(c); return [l + (c[0] - l) * amount, l + (c[1] - l) * amount, l + (c[2] - l) * amount]; };
const curve1 = (x: number, amount: number) => { const s = x * x * (3 - 2 * x); return x + amount * (s - x); };
const curve = (c: V3, amount: number): V3 => [curve1(c[0], amount), curve1(c[1], amount), curve1(c[2], amount)];
const lift = (c: V3, black: number, white: number): V3 => [black + c[0] * (white - black), black + c[1] * (white - black), black + c[2] * (white - black)];
const mul = (c: V3, m: V3): V3 => [c[0] * m[0], c[1] * m[1], c[2] * m[2]];

export function mapLook(look: BuiltInLook, input: V3): V3 {
  let c: V3 = [input[0], input[1], input[2]];
  switch (look) {
    case 'aiPolish': {
      c = curve(c, 0.25); c = saturate(c, 1.08); c = mul(c, [1.02, 1.0, 0.97]);
      const k = (v: number) => (v > 0.85 ? 0.85 + (v - 0.85) * 0.7 : v);
      c = [k(c[0]), k(c[1]), k(c[2])];
      break;
    }
    case 'logRestore':
      c = [Math.pow(Math.max(0, c[0]), 1.15), Math.pow(Math.max(0, c[1]), 1.15), Math.pow(Math.max(0, c[2]), 1.15)];
      c = curve(c, 0.75); c = saturate(c, 1.4);
      break;
    case 'tealOrange': {
      const l = luma(c);
      c = [c[0] + -0.06 * (1 - l) + 0.07 * l, c[1] + 0.01 * (1 - l) + 0.015 * l, c[2] + 0.07 * (1 - l) + -0.06 * l];
      c = curve(c, 0.3); c = saturate(c, 1.1);
      break;
    }
    case 'warmFilm':
      c = mul(c, [1.05, 1.0, 0.9]); c = curve(c, 0.3); c = saturate(c, 0.9); c = lift(c, 0.04, 0.97);
      break;
    case 'coolBlue':
      c = mul(c, [0.93, 1.0, 1.07]); c = curve(c, 0.2); c = saturate(c, 0.95);
      break;
    case 'vivid':
      c = curve(c, 0.35); c = saturate(c, 1.35);
      break;
    case 'fadedMatte':
      c = curve(c, 0.15); c = saturate(c, 0.8); c = lift(c, 0.09, 0.92);
      break;
    case 'blackWhite': {
      const v = curve1(luma(c), 0.3);
      c = [v, v, v];
      break;
    }
  }
  return [Math.min(1, Math.max(0, c[0])), Math.min(1, Math.max(0, c[1])), Math.min(1, Math.max(0, c[2]))];
}

export interface CubeLUT { size: number; data: Float32Array }
export const MAX_CUBE_SIZE = 64;

export function bakeLook(look: BuiltInLook, size = 33): CubeLUT {
  const data = new Float32Array(size * size * size * 4);
  const scale = size - 1;
  let i = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    const c = mapLook(look, [r / scale, g / scale, b / scale]);
    data[i++] = c[0]; data[i++] = c[1]; data[i++] = c[2]; data[i++] = 1;
  }
  return { size, data };
}

const NUM = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** Adobe/Resolve `.cube`: LUT_3D_SIZE (2…256) or LUT_1D_SIZE, optional TITLE, and a 0…1 domain. */
export function parseCube(text: string): CubeLUT {
  let size3: number | undefined, size1: number | undefined;
  const rows: number[] = [];
  const bad = (detail: string) => invalid('无法读取 LUT 文件：{0}', [detail]);
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const hash = raw.indexOf('#');
    const line = (hash >= 0 ? raw.slice(0, hash) : raw).replace(/^[ \t]+|[ \t]+$/g, '');
    if (!line) continue;
    const first = line[0];
    if ((first >= '0' && first <= '9') || first === '-' || first === '+' || first === '.') {
      const parts = line.split(/[ \t]+/);
      if (parts.length !== 3 || !parts.every((x) => NUM.test(x))) throw bad(`无法识别的行：${line.slice(0, 40)}`);
      const v = parts.map(Number);
      if (!v.every((x) => Number.isFinite(x) && Math.abs(x) < 1e6)) throw bad(`无法识别的行：${line.slice(0, 40)}`);
      rows.push(v[0], v[1], v[2]);
      continue;
    }
    const parts = line.split(/[ \t]+/);
    const keyword = parts[0].toUpperCase();
    switch (keyword) {
      case 'TITLE': case 'LUT_3D_INPUT_RANGE': case 'LUT_1D_INPUT_RANGE': continue;
      case 'LUT_3D_SIZE': {
        const n = Number(parts[1]);
        if (parts.length !== 2 || !Number.isInteger(n) || n < 2 || n > 256) throw bad('LUT_3D_SIZE');
        size3 = n; break;
      }
      case 'LUT_1D_SIZE': {
        const n = Number(parts[1]);
        if (parts.length !== 2 || !Number.isInteger(n) || n < 2 || n > 65536) throw bad('LUT_1D_SIZE');
        size1 = n; break;
      }
      case 'DOMAIN_MIN': case 'DOMAIN_MAX': {
        const expected = keyword === 'DOMAIN_MIN' ? 0 : 1;
        if (parts.length !== 4 || !parts.slice(1).every((x) => NUM.test(x) && Math.abs(Number(x) - expected) < 1e-6)) throw bad('仅支持 0–1 的 DOMAIN');
        break;
      }
      default: throw bad(`无法识别的行：${line.slice(0, 40)}`);
    }
  }
  if (size3 !== undefined) {
    const n = size3;
    if (size1 !== undefined || rows.length !== n * n * n * 3) throw bad(`数据行数应为 ${n * n * n}`);
    const data = new Float32Array(n * n * n * 4);
    for (let i = 0, j = 0; i < rows.length; i += 3) { data[j++] = rows[i]; data[j++] = rows[i + 1]; data[j++] = rows[i + 2]; data[j++] = 1; }
    const lut = { size: n, data };
    return n > MAX_CUBE_SIZE ? resampleCube(lut, 33) : lut;
  }
  if (size1 !== undefined) {
    const n = size1;
    if (rows.length !== n * 3) throw bad(`数据行数应为 ${n}`);
    const lookup = (x: number, ch: number) => {
      const p = x * (n - 1), i = Math.min(n - 2, Math.trunc(p)), f = p - i;
      return rows[i * 3 + ch] * (1 - f) + rows[(i + 1) * 3 + ch] * f;
    };
    const size = 33, scale = size - 1;
    const tab = [0, 1, 2].map((ch) => Array.from({ length: size }, (_, k) => lookup(k / scale, ch)));
    const data = new Float32Array(size * size * size * 4);
    let j = 0;
    for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
      data[j++] = tab[0][r]; data[j++] = tab[1][g]; data[j++] = tab[2][b]; data[j++] = 1;
    }
    return { size, data };
  }
  throw bad('缺少 LUT_3D_SIZE');
}

/** Trilinear sample at normalized coordinates. */
export function sampleCube(lut: CubeLUT, c: V3): V3 {
  const s = lut.size - 1;
  const axis = (v: number): [number, number, number] => { const p = Math.min(1, Math.max(0, v)) * s, i = Math.min(lut.size - 2, Math.trunc(p)); return [i, i + 1, p - i]; };
  const [r0, r1, fr] = axis(c[0]), [g0, g1, fg] = axis(c[1]), [b0, b1, fb] = axis(c[2]);
  const at = (r: number, g: number, b: number): V3 => { const i = ((b * lut.size + g) * lut.size + r) * 4; return [lut.data[i], lut.data[i + 1], lut.data[i + 2]]; };
  const mix = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const c00 = mix(at(r0, g0, b0), at(r1, g0, b0), fr), c10 = mix(at(r0, g1, b0), at(r1, g1, b0), fr);
  const c01 = mix(at(r0, g0, b1), at(r1, g0, b1), fr), c11 = mix(at(r0, g1, b1), at(r1, g1, b1), fr);
  return mix(mix(c00, c10, fg), mix(c01, c11, fg), fb);
}

export function resampleCube(lut: CubeLUT, n: number): CubeLUT {
  const scale = n - 1, data = new Float32Array(n * n * n * 4);
  let j = 0;
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    const c = sampleCube(lut, [r / scale, g / scale, b / scale]);
    data[j++] = c[0]; data[j++] = c[1]; data[j++] = c[2]; data[j++] = 1;
  }
  return { size: n, data };
}
