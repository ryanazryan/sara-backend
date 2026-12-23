export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 16_000_000;
export type MediaType = "image/jpeg" | "image/png" | "image/webp" | "application/pdf";
export type SourceType = "IMAGE" | "DOCUMENT";
export class MediaError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message); this.name = "MediaError";
  }
}
const invalid = () => new MediaError(422, "MEDIA_INVALID", "File is invalid, unsupported or exceeds image dimension limits");
const ascii = (b: Buffer, start: number, end: number) => b.toString("latin1", start, end);
export function mediaType(value: unknown, source: SourceType): MediaType | null {
  if (typeof value !== "string") return null;
  const mime = value.trim().toLowerCase();
  if (source === "DOCUMENT") return mime === "application/pdf" ? mime : null;
  return mime === "image/jpeg" || mime === "image/png" || mime === "image/webp" ? mime : null;
}
function dimensions(w: number, h: number) {
  if (!w || !h) throw invalid();
  if (w > 8192 || h > 8192 || w * h > MAX_IMAGE_PIXELS) throw new MediaError(422,"MEDIA_DIMENSIONS","Image exceeds 16 megapixels or 8192 pixels per side; resize and retry");
}
function png(b: Buffer) {
  if (b.length < 45 || !b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) || b.readUInt32BE(8) !== 13 || ascii(b, 12, 16) !== "IHDR") throw invalid();
  dimensions(b.readUInt32BE(16), b.readUInt32BE(20));
  let p = 8, data = false, end = false;
  while (p + 12 <= b.length) {
    const n = b.readUInt32BE(p), kind = ascii(b, p + 4, p + 8), next = p + 12 + n;
    if (next > b.length || kind === "acTL" || kind === "fcTL" || kind === "fdAT") throw invalid();
    if (kind === "IDAT") data = true;
    if (kind === "IEND") { end = n === 0 && next === b.length; break; }
    p = next;
  }
  if (!data || !end) throw invalid();
}
function jpeg(b: Buffer) {
  if (b.length < 20 || b[0] !== 0xff || b[1] !== 0xd8 || b[b.length-2] !== 0xff || b[b.length-1] !== 0xd9) throw invalid();
  let p = 2, frame = false;
  while (p < b.length - 2) {
    if (b[p++] !== 0xff) throw invalid();
    while (p < b.length && b[p] === 0xff) p++;
    const marker = b[p++];
    if (p + 2 > b.length) throw invalid();
    const n = b.readUInt16BE(p);
    if (n < 2 || p + n > b.length) throw invalid();
    // Baseline and progressive Huffman-coded JPEG, not every JPEG extension.
    if (marker === 0xc0 || marker === 0xc2) {
      if (frame || n < 8) throw invalid();
      dimensions(b.readUInt16BE(p+5), b.readUInt16BE(p+3)); frame = true;
    }
    if (marker === 0xda) { if (!frame || p + n >= b.length-2) throw invalid(); return; }
    p += n;
  }
  throw invalid();
}
function webp(b: Buffer) {
  if (b.length < 20 || ascii(b,0,4) !== "RIFF" || ascii(b,8,12) !== "WEBP" || b.readUInt32LE(4)+8 !== b.length) throw invalid();
  let p = 12, image = false, canvas: [number,number] | null = null;
  while (p+8 <= b.length) {
    const kind = ascii(b,p,p+4), n = b.readUInt32LE(p+4), s = p+8, next = s+n+(n%2);
    if (next > b.length || kind === "ANIM" || kind === "ANMF") throw invalid();
    if (kind === "VP8X") {
      if (p !== 12 || n !== 10 || (b[s] & 2)) throw invalid();
      canvas = [b.readUIntLE(s+4,3)+1,b.readUIntLE(s+7,3)+1]; dimensions(...canvas);
    }
    if (kind === "VP8 " || kind === "VP8L") {
      if (image) throw invalid();
      let w:number,h:number;
      if (kind === "VP8 ") {
        if (n < 10 || (b[s] & 1) || !b.subarray(s+3,s+6).equals(Buffer.from([0x9d,1,0x2a]))) throw invalid();
        w = b.readUInt16LE(s+6)&0x3fff; h = b.readUInt16LE(s+8)&0x3fff;
      } else {
        if (n < 5 || b[s] !== 0x2f) throw invalid();
        const packed = b.readUInt32LE(s+1); w = (packed&0x3fff)+1; h = ((packed>>>14)&0x3fff)+1;
      }
      dimensions(w,h); if (canvas && (canvas[0] !== w || canvas[1] !== h)) throw invalid(); image = true;
    }
    p = next;
  }
  if (!image || p !== b.length) throw invalid();
}
// Lightweight structural checks, NOT full decoding, malware scanning or PDF page-count validation.
export function validateMedia(body: unknown, mime: MediaType): Buffer {
  if (!Buffer.isBuffer(body) || !body.length) throw invalid();
  if (body.length > MAX_MEDIA_BYTES) throw new MediaError(413,"MEDIA_TOO_LARGE","File exceeds 5 MiB");
  switch (mime) {
    case "image/png": png(body); break;
    case "image/jpeg": jpeg(body); break;
    case "image/webp": webp(body); break;
    case "application/pdf":
      if (body.length < 32 || !/^%PDF-(?:1\.[0-7]|2\.0)(?:\r|\n)/.test(ascii(body,0,16)) || !/%%EOF[\x00\t\r\n\f ]*$/.test(ascii(body,Math.max(0,body.length-1024),body.length))) throw invalid();
      break;
    default: throw invalid();
  }
  return body;
}
