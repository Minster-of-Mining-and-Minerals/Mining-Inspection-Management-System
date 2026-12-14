"use strict";
/**
 * What a file really is, from its own bytes. The name and the type sent by the browser can be
 * anything, so they only help to tell apart formats that look the same inside (.doc / .xls / .ppt).
 *
 *   detectFile(path, name)      → { kind: "image" | "document" | "video", ext, mime } or null (not an accepted format)
 *   servedType(mime, name)      → { mime, inline }: how a stored file may be sent to a browser
 */
const fsp = require("fs/promises");
const path = require("path");

const OFFICE = {
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
const IMAGE = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif" };
const VIDEO = { mp4: "video/mp4", mov: "video/quicktime", "3gp": "video/3gpp", webm: "video/webm", mkv: "video/x-matroska" };
const TEXT = { csv: "text/csv", txt: "text/plain" };
const BY_EXT = { ...IMAGE, jpeg: "image/jpeg", ...VIDEO, pdf: "application/pdf", ...OFFICE, ...TEXT };
const KNOWN = new Set(Object.values(BY_EXT));

const extOf = (name) => path.extname(name || "").slice(1).toLowerCase();

/** Image type from the first bytes: "png" | "jpg" | "webp" | null. SVG is never accepted (it can hold scripts). */
const imageType = (buf) => {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.length >= 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "webp";
  return null;
};

/** MP4 / MOV / 3GP / HEIC share one container; the "brand" after "ftyp" tells which. */
const isoType = (head) => {
  const box = head.toString("latin1", 4, 8);
  if (["moov", "mdat", "wide", "free", "skip"].includes(box)) return "mov"; // old QuickTime files have no brand
  if (box !== "ftyp") return null;
  const brand = head.toString("latin1", 8, 12);
  if (/^(hei[cxmsf]|hev[cxms])$/.test(brand)) return "heic";
  if (/^(mif1|msf1)$/.test(brand)) {
    const others = head.toString("latin1", 16, Math.min(head.length, Math.max(16, head.readUInt32BE(0))));
    return others.includes("avif") ? null : /hei[cxms]|hev[cxms]/.test(others) ? "heic" : "heif";
  }
  if (/^(avif|avis|M4A |M4B |M4P )$/.test(brand)) return null; // AVIF and sound files are not accepted
  if (brand === "qt  ") return "mov";
  return brand.startsWith("3g") ? "3gp" : "mp4";
};

/** Plain text: no zero bytes (unless UTF-16 with its mark), so programs and archives don't pass as .txt / .csv. */
const looksLikeText = (head) => {
  if (head.length >= 2 && ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff))) return true;
  return !head.includes(0);
};

const detect = (head, tail, name) => {
  const ext = extOf(name);
  const is = (kind, e, map) => ({ kind, ext: e, mime: map[e] });
  const img = imageType(head);
  if (img) return is("image", img, IMAGE);
  if (head.length >= 12) {
    const iso = isoType(head);
    if (iso) return IMAGE[iso] ? is("image", iso, IMAGE) : is("video", iso, VIDEO);
  }
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) return is("video", head.includes("webm") ? "webm" : "mkv", VIDEO);
  // Some programs write a few bytes before the PDF mark; readers accept it in the first 1024
  if (head.subarray(0, 1024).includes("%PDF-")) return ext === "pdf" || head.subarray(0, 5).equals(Buffer.from("%PDF-")) ? is("document", "pdf", BY_EXT) : null;
  // Word / Excel / PowerPoint 97-2003, and newer ones with a password
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return OFFICE[ext] ? is("document", ext, OFFICE) : null;
  // New Office files are ZIP files with these parts inside; the list of parts is at the end of the file
  if (head.length >= 4 && head.readUInt32BE(0) === 0x504b0304) {
    const has = (part) => head.includes(part) || tail.includes(part);
    if (!OFFICE[ext] || !has("[Content_Types].xml")) return null;
    const real = has("word/") ? "docx" : has("xl/") ? "xlsx" : has("ppt/") ? "pptx" : null;
    return real && is("document", real, OFFICE);
  }
  if (ext === "doc" && head.subarray(0, 5).equals(Buffer.from("{\\rtf"))) return is("document", "doc", OFFICE);
  if (TEXT[ext] && looksLikeText(head)) return is("document", ext, TEXT);
  return null;
};

const HEAD = 4096;
const TAIL = 512 * 1024;
const detectFile = async (filePath, name) => {
  const fh = await fsp.open(filePath, "r");
  try {
    const { size } = await fh.stat();
    const read = async (length, position) => {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await fh.read(buf, 0, length, position);
      return buf.subarray(0, bytesRead);
    };
    const head = await read(Math.min(HEAD, size), 0);
    const zip = head.length >= 4 && head.readUInt32BE(0) === 0x504b0304;
    const tail = zip ? await read(Math.min(TAIL, size), Math.max(0, size - TAIL)) : Buffer.alloc(0);
    return detect(head, tail, name);
  } finally {
    await fh.close();
  }
};

/**
 * Photos, videos and PDFs may open in the page; everything else is a download. Files saved before
 * the content check can hold any type, so an unknown one is replaced using the name.
 */
const servedType = (mime, name) => {
  const type = KNOWN.has(mime) ? mime : BY_EXT[extOf(name)] || "application/octet-stream";
  return { mime: type, inline: /^(image|video)\//.test(type) || type === "application/pdf" };
};

module.exports = { detectFile, imageType, servedType };
