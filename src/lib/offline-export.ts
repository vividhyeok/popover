import type { Song } from "./types";

export type LrcLayout = "bilingual" | "inline";

function cleanLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function timestamp(seconds: number): string {
  const cs = Math.max(0, Math.round(seconds * 100));
  const minutes = Math.floor(cs / 6000);
  const second = Math.floor(cs / 100) % 60;
  return "[" + String(minutes).padStart(2, "0") + ":" + String(second).padStart(2, "0") + "." + String(cs % 100).padStart(2, "0") + "]";
}

export function makeBilingualLrc(song: Pick<Song, "title" | "artist" | "lyrics" | "syncOffsetMs">, layout: LrcLayout, isStudyLine: (english: string) => boolean): string {
  const offset = Number.isFinite(song.syncOffsetMs) ? song.syncOffsetMs / 1000 : 0;
  const lines = ["[ti:" + cleanLine(song.title).replace(/[\[\]]/g, "") + "]", "[ar:" + cleanLine(song.artist).replace(/[\[\]]/g, "") + "]"];
  for (const line of [...song.lyrics].sort((a, b) => a.start - b.start)) {
    if (!Number.isFinite(line.start) || !isStudyLine(line.english)) continue;
    const time = timestamp(line.start - offset);
    const en = cleanLine(line.english);
    const ko = cleanLine(line.korean ?? "");
    if (layout === "inline") lines.push(time + en + (ko ? " / " + ko : ""));
    else {
      lines.push(time + en);
      if (ko) lines.push(time + ko);
    }
  }
  return lines.join("\r\n") + "\r\n";
}

export function offlineFilename(title: string, artist: string): string {
  const filename = [artist, title].map(cleanLine).filter(Boolean).join(" - ")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/g, "").slice(0, 160);
  return (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(filename) ? "_" + filename : filename) || "Popover";
}

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
  return value >>> 0;
});

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// Store both files without recompressing the already-compressed audio.
// UTF-8 names and standard ZIP32 headers work with Android's built-in unzip tools.
export async function makeStudyZip(stem: string, mp3: Blob, lrc: string): Promise<Blob> {
  if (mp3.size > 100 * 1024 * 1024) throw new Error("100MB 이하의 MP3를 선택해주세요.");
  const entries = [
    { name: stem + ".mp3", blob: mp3 },
    { name: stem + ".lrc", blob: new Blob([lrc], { type: "text/plain;charset=utf-8" }) },
  ];
  const encoder = new TextEncoder();
  const body: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0;
  let directorySize = 0;

  for (const { name, blob } of entries) {
    const nameBytes = encoder.encode(name);
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    const size = blob.size;
    const local = new ArrayBuffer(30 + nameBytes.length);
    const h = new DataView(local);
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 20, true);
    h.setUint16(6, 0x0800, true);
    h.setUint16(12, 33, true);
    h.setUint32(14, crc, true);
    h.setUint32(18, size, true);
    h.setUint32(22, size, true);
    h.setUint16(26, nameBytes.length, true);
    new Uint8Array(local).set(nameBytes, 30);
    body.push(local, blob);

    const central = new ArrayBuffer(46 + nameBytes.length);
    const c = new DataView(central);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(14, 33, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, size, true);
    c.setUint32(24, size, true);
    c.setUint16(28, nameBytes.length, true);
    c.setUint32(42, offset, true);
    new Uint8Array(central).set(nameBytes, 46);
    directory.push(central);
    directorySize += central.byteLength;
    offset += local.byteLength + size;
  }

  const end = new ArrayBuffer(22);
  const e = new DataView(end);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, entries.length, true);
  e.setUint16(10, entries.length, true);
  e.setUint32(12, directorySize, true);
  e.setUint32(16, offset, true);
  return new Blob([...body, ...directory, end], { type: "application/zip" });
}
