import { config } from "../config.js";

/**
 * Local embeddings (bge-small-en-v1.5, 384 dims, quantised ONNX) via transformers.js.
 * Document text is embedded on our own server: it is not sent to a third-party embedding API.
 * The model (~35 MB) downloads once into DATA_DIR/models on first use.
 */
export const EMBED_DIM = 384;
const MODEL = "Xenova/bge-small-en-v1.5";
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

type Extractor = (texts: string[], opts: { pooling: "cls"; normalize: boolean }) => Promise<{ data: Float32Array; dims: number[] }>;
let extractorPromise: Promise<Extractor> | null = null;

async function getExtractor(): Promise<Extractor> {
  if (!extractorPromise) {
    extractorPromise = (async () => {
      const t = await import("@huggingface/transformers");
      t.env.cacheDir = config.modelCacheDir;
      t.env.allowLocalModels = true;
      const pipe = await t.pipeline("feature-extraction", MODEL, { dtype: "q8" });
      return pipe as unknown as Extractor;
    })().catch((e) => {
      extractorPromise = null;
      throw e;
    });
  }
  return extractorPromise;
}

export async function embedTexts(texts: string[], batchSize = 16): Promise<Float32Array[]> {
  const ex = await getExtractor();
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize).map((t) => t.slice(0, 2000));
    const res = await ex(batch, { pooling: "cls", normalize: true });
    for (let j = 0; j < batch.length; j++) out.push(Float32Array.from(res.data.subarray(j * EMBED_DIM, (j + 1) * EMBED_DIM)));
  }
  return out;
}

export async function embedQuery(q: string): Promise<Float32Array> {
  const [v] = await embedTexts([QUERY_PREFIX + q]);
  return v;
}

export function warmup() {
  return getExtractor().then(() => undefined);
}

export const toBlob = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
export const fromBlob = (b: Buffer) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

export function dot(a: Float32Array, b: Float32Array) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
