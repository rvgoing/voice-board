import { env, pipeline, Tensor } from './vendor/transformers.mjs';
import { Converter } from './vendor/opencc-cn2t.mjs';

env.allowLocalModels = true;
env.allowRemoteModels = false;
env.localModelPath = new URL('./vendor/models/', import.meta.url).href;
env.backends.onnx.wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;
env.backends.onnx.wasm.numThreads = 1;

// Keep the decoder below GitHub's browser-upload limit without changing its weights.
const decoderUrl = new URL(
  './vendor/models/onnx-community/whisper-tiny/onnx/decoder_model_merged_quantized.onnx',
  import.meta.url,
).href;
const fetchAsset = self.fetch.bind(self);
self.fetch = async (input, options) => {
  if (String(input) !== decoderUrl) return fetchAsset(input, options);
  const response = await fetchAsset(decoderUrl + '.gz', options);
  if (!response.ok || !response.body) return response;
  const body = response.body.pipeThrough(new DecompressionStream('gzip'));
  return new Response(body, { headers: { 'Content-Type': 'application/octet-stream' } });
};

const toTaiwanChinese = Converter({ from: 'cn', to: 'twp' });
let pipelinePromise;
self.onmessage = async ({ data: { samples, language, preload } }) => {
  let phase = 'model';
  try {
    if (!pipelinePromise) {
      pipelinePromise = pipeline('automatic-speech-recognition', 'onnx-community/whisper-tiny', {
        device: 'wasm',
        dtype: 'q8',
      });
      pipelinePromise.catch(() => { pipelinePromise = undefined; });
    }
    const recognize = await pipelinePromise;
    if (preload) return;
    phase = 'transcribing';
    self.postMessage({ state: phase, language });
    const { processor, model, tokenizer } = recognize;
    const { input_features } = await processor(samples);
    const config = model.generation_config;
    let detected = language;
    if (!detected) {
      const startToken = new Tensor('int64', [BigInt(config.decoder_start_token_id)], [1, 1]);
      const { logits } = await model({ input_features, decoder_input_ids: startToken });
      // Whisper predicts the spoken language as the first token after the start token.
      detected = logits.data[config.lang_to_id['<|zh|>']] > logits.data[config.lang_to_id['<|en|>']]
        ? 'zh' : 'en';
    }
    const tokens = await model.generate({
      inputs: input_features,
      language: detected,
      task: 'transcribe',
      return_timestamps: false,
      max_new_tokens: 128,
    });
    const [transcript] = tokenizer.batch_decode(tokens, { skip_special_tokens: true });
    const text = detected === 'zh' ? toTaiwanChinese(transcript) : transcript;
    self.postMessage({ state: 'complete', text, language: detected });
  } catch (error) {
    if (!preload) self.postMessage({ state: 'error', phase, message: error.message });
  }
};
