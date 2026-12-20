// Local AI model catalog. Revisions are pinned (commit hashes on Hugging Face) so the exact same weights are
// downloaded every time; file sizes are the pinned files' sizes and are verified after download.
// Nothing is downloaded until the user presses Download for a model in the AI dialog.

export type ModelKind = 'asr' | 'mt';
export type Variant = 'wasm' | 'webgpu';

export interface ModelFile { path: string; size: number }
export interface ModelSpec {
  id: string;
  kind: ModelKind;
  repo: string;
  revision: string;
  title: string;
  /** Languages the model handles (for MT: [source, target]). */
  languages: string[];
  license: string;
  licenseUrl: string;
  /** Files for each runtime variant. */
  variants: Partial<Record<Variant, { dtype: string | Record<string, string>; files: ModelFile[] }>>;
  /** Rough working-set estimate in MB while running (not a measurement). */
  memoryMB: number;
  note?: string;
}

const HF = 'https://huggingface.co/';
export const modelFileUrl = (m: ModelSpec, path: string) => `${HF}${m.repo}/resolve/${m.revision}/${path}`;

const whisperCommon: ModelFile[] = [
  { path: 'config.json', size: 2243 },
  { path: 'generation_config.json', size: 3772 },
  { path: 'preprocessor_config.json', size: 339 },
  { path: 'tokenizer.json', size: 2480466 },
  { path: 'tokenizer_config.json', size: 282683 },
];
const withSizes = (base: ModelFile[], overrides: Record<string, number>): ModelFile[] => base.map((f) => ({ ...f, size: overrides[f.path] ?? f.size }));

function whisper(id: string, title: string, revision: string, sizes: { common: Record<string, number>; enc8: number; dec8: number; enc16: number; dec16: number }, memoryMB: number, note?: string): ModelSpec {
  const common = withSizes(whisperCommon, sizes.common);
  return {
    id, kind: 'asr', repo: `onnx-community/${id}`, revision, title, languages: ['fr', 'en', 'zh', 'auto'],
    license: 'Apache-2.0 (OpenAI Whisper weights)', licenseUrl: `https://huggingface.co/openai/${id}`,
    variants: {
      wasm: { dtype: 'q8', files: [...common, { path: 'onnx/encoder_model_quantized.onnx', size: sizes.enc8 }, { path: 'onnx/decoder_model_merged_quantized.onnx', size: sizes.dec8 }] },
      webgpu: { dtype: { encoder_model: 'fp16', decoder_model_merged: 'fp16' }, files: [...common, { path: 'onnx/encoder_model_fp16.onnx', size: sizes.enc16 }, { path: 'onnx/decoder_model_merged_fp16.onnx', size: sizes.dec16 }] },
    },
    memoryMB, note,
  };
}

function opus(pair: string, revision: string, sizes: { config: number; tokenizer: number; tokenizerConfig: number; enc: number; dec: number }, license: string): ModelSpec {
  const [from, to] = pair.split('-');
  return {
    id: `opus-mt-${pair}`, kind: 'mt', repo: `Xenova/opus-mt-${pair}`, revision, title: `OPUS-MT ${from.toUpperCase()} → ${to.toUpperCase()}`,
    languages: [from, to], license, licenseUrl: `https://huggingface.co/Helsinki-NLP/opus-mt-${pair}`,
    variants: {
      wasm: { dtype: 'q8', files: [
        { path: 'config.json', size: sizes.config }, { path: 'generation_config.json', size: 293 },
        { path: 'tokenizer.json', size: sizes.tokenizer }, { path: 'tokenizer_config.json', size: sizes.tokenizerConfig },
        { path: 'onnx/encoder_model_quantized.onnx', size: sizes.enc }, { path: 'onnx/decoder_model_merged_quantized.onnx', size: sizes.dec },
      ] },
    },
    memoryMB: 450,
  };
}

export const MODELS: ModelSpec[] = [
  whisper('whisper-tiny', 'Whisper tiny', 'ff4177021cc41f7db950912b73ea4fdf7d01d8e7',
    { common: {}, enc8: 10124990, dec8: 30719241, enc16: 16519192, dec16: 59593896 }, 300, 'Fastest; lowest accuracy, especially for Chinese.'),
  whisper('whisper-base', 'Whisper base', '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c',
    { common: { 'generation_config.json': 3832, 'tokenizer_config.json': 282682 }, enc8: 23201314, dec8: 53693315, enc16: 41332612, dec16: 104727818 }, 500),
  whisper('whisper-small', 'Whisper small', '36050c46d777d46dc4b5f43f6d90574fc38f8732',
    { common: { 'config.json': 2227, 'generation_config.json': 3893 }, enc8: 92326160, dec8: 156750845, enc16: 176607756, dec16: 308583076 }, 1400, 'Best accuracy of the three; slow without WebGPU.'),
  opus('fr-en', '6b166a182780e118c997879d0ad5be4b53671644', { config: 1411, tokenizer: 5637839, tokenizerConfig: 280, enc: 50090398, dec: 57381512 }, 'Apache-2.0 (Helsinki-NLP)'),
  opus('en-fr', '28726206f80896b90035bd99cccd5cc1e151f916', { config: 1411, tokenizer: 5637839, tokenizerConfig: 280, enc: 50090398, dec: 57381512 }, 'Apache-2.0 (Helsinki-NLP)'),
  opus('en-zh', '046f55aec303cdee3e0318604406d4df20f1e8ea', { config: 1503, tokenizer: 6380952, tokenizerConfig: 282, enc: 52899742, dec: 60212804 }, 'Apache-2.0 (Helsinki-NLP)'),
  opus('zh-en', '39d480d52a9ea3065a1f117adfe4dbc55de10e6f', { config: 1389, tokenizer: 6381339, tokenizerConfig: 282, enc: 52899742, dec: 60212804 }, 'CC-BY-4.0 (Helsinki-NLP)'),
];

export const modelById = (id: string) => MODELS.find((m) => m.id === id);
export const variantSize = (m: ModelSpec, v: Variant) => (m.variants[v]?.files ?? []).reduce((n, f) => n + f.size, 0);

export type LangCode = 'fr' | 'en' | 'zh';
/** Translation route for a language pair: direct where a model exists, otherwise through English (disclosed in the UI). */
export function translationRoute(from: LangCode, to: LangCode): ModelSpec[] {
  if (from === to) return [];
  const direct = modelById(`opus-mt-${from}-${to}`);
  if (direct) return [direct];
  return [modelById(`opus-mt-${from}-en`)!, modelById(`opus-mt-en-${to}`)!];
}
