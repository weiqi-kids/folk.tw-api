// 上傳影像判型（2026-12-07）：只看檔頭 magic bytes，不信瀏覽器自報的 mimetype。
// 只認 OpenAI images/edits 吃得下的 JPEG／PNG／WebP，其他（HEIC、SVG、TIFF、偽裝檔…）回 null。
export function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
