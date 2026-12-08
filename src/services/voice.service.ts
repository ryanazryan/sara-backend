export const MAX_VOICE_BYTES = 2 * 1024 * 1024;
export const VOICE_MODEL = "whisper-large-v3-turbo";
const MAX_IN_FLIGHT = 2;
const MAX_RESPONSE_BYTES = 32 * 1024;
let inFlight = 0;

export class VoiceError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); this.name = "VoiceError"; }
}
const invalid = () => new VoiceError(422, "INVALID_AUDIO", "Use a 1-60 second, 16 kHz mono 16-bit PCM WAV recording");

// Parse the actual RIFF container; never trust a client-supplied duration or extension.
export function validateVoiceWav(audio: unknown): number {
  if (!Buffer.isBuffer(audio) || audio.length < 44 || audio.length > MAX_VOICE_BYTES ||
      audio.toString("latin1", 0, 4) !== "RIFF" || audio.toString("latin1", 8, 12) !== "WAVE" ||
      audio.readUInt32LE(4) + 8 !== audio.length) throw invalid();
  let offset = 12, fmt = false, dataBytes: number | null = null;
  while (offset < audio.length) {
    if (offset + 8 > audio.length) throw invalid();
    const name = audio.toString("latin1", offset, offset + 4);
    const size = audio.readUInt32LE(offset + 4), start = offset + 8, end = start + size;
    if (end + (size % 2) > audio.length) throw invalid();
    if (name === "fmt ") {
      if (fmt || size !== 16 || audio.readUInt16LE(start) !== 1 || audio.readUInt16LE(start + 2) !== 1 ||
          audio.readUInt32LE(start + 4) !== 16000 || audio.readUInt32LE(start + 8) !== 32000 ||
          audio.readUInt16LE(start + 12) !== 2 || audio.readUInt16LE(start + 14) !== 16) throw invalid();
      fmt = true;
    } else if (name === "data") {
      if (!fmt || dataBytes !== null || size % 2 !== 0) throw invalid();
      dataBytes = size;
    } else if (name !== "JUNK" && name !== "LIST" && name !== "PAD ") throw invalid();
    offset = end + (size % 2);
  }
  if (!fmt || dataBytes === null || dataBytes < 32000 || dataBytes > 60 * 32000) throw invalid();
  return dataBytes / 32000;
}

// Rebuild a canonical WAV so metadata chunks (e.g. recorder information) are not sent to the provider.
function canonicalWav(audio: Buffer): Buffer {
  for (let offset = 12; offset < audio.length;) {
    const size = audio.readUInt32LE(offset + 4);
    if (audio.toString("latin1", offset, offset + 4) === "data") {
      const result = Buffer.alloc(44 + size);
      result.write("RIFF", 0); result.writeUInt32LE(result.length - 8, 4); result.write("WAVEfmt ", 8);
      result.writeUInt32LE(16, 16); result.writeUInt16LE(1, 20); result.writeUInt16LE(1, 22);
      result.writeUInt32LE(16000, 24); result.writeUInt32LE(32000, 28); result.writeUInt16LE(2, 32); result.writeUInt16LE(16, 34);
      result.write("data", 36); result.writeUInt32LE(size, 40); audio.copy(result, 44, offset + 8, offset + 8 + size);
      return result;
    }
    offset += 8 + size + (size % 2);
  }
  throw invalid();
}
const unavailable = () => new VoiceError(503, "VOICE_UNAVAILABLE", "Voice transcription is temporarily unavailable; use text input instead");
async function readBounded(response: Response): Promise<unknown> {
  if (!response.body || Number(response.headers.get("content-length") ?? 0) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel(); throw unavailable();
  }
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      bytes += value.byteLength; if (bytes > MAX_RESPONSE_BYTES) throw unavailable(); chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}
export type VoiceResult = { text: string; language: "id"; durationSeconds: number; fitsPlanner: boolean };

export async function transcribeVoice(audio: Buffer, env: NodeJS.ProcessEnv = process.env, request: typeof fetch = fetch): Promise<VoiceResult> {
  const durationSeconds = validateVoiceWav(audio);
  const apiKey = env.GROQ_API_KEY?.trim();
  if (env.VOICE_ENABLED !== "true" || !apiKey) throw new VoiceError(503, "VOICE_DISABLED", "Voice input is not configured; use text input instead");
  if (inFlight >= MAX_IN_FLIGHT) throw new VoiceError(429, "VOICE_BUSY", "Voice transcription is busy; retry later");
  inFlight++;
  try {
    const form = new FormData();
    form.set("file", new Blob([Uint8Array.from(canonicalWav(audio))], { type: "audio/wav" }), "voice.wav");
    form.set("model", VOICE_MODEL); form.set("language", "id"); form.set("response_format", "json"); form.set("temperature", "0");
    const response = await request("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form,
      redirect: "error", signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429) throw new VoiceError(429, "VOICE_PROVIDER_RATE_LIMITED", "Voice provider quota reached; retry later or use text input");
      throw unavailable();
    }
    const result = await readBounded(response);
    if (typeof result !== "object" || result === null || !("text" in result) || typeof result.text !== "string") throw unavailable();
    const text = result.text.trim();
    if (!text) throw new VoiceError(422, "VOICE_EMPTY", "No usable speech was transcribed");
    if (text.length > 2000) throw new VoiceError(422, "VOICE_TRANSCRIPT_TOO_LONG", "Record a shorter command");
    return { text, language: "id", durationSeconds, fitsPlanner: text.length >= 4 && text.length <= 500 };
  } catch (error) { if (error instanceof VoiceError) throw error; throw unavailable(); }
  finally { inFlight--; }
}
