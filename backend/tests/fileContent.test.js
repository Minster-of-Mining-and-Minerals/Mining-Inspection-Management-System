"use strict";
/** Uploads are judged by what is inside the file, not by its name (utils/fileContent.js). */
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ExcelJS = require("exceljs");
const { detectFile, servedType } = require("../utils/fileContent");

let dir;
before(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), "mims-files-"))));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

let n = 0;
const check = async (content, name) => {
  const p = path.join(dir, String(n++));
  fs.writeFileSync(p, content);
  const r = await detectFile(p, name);
  return r && `${r.kind}/${r.ext}`;
};
const ftyp = (brand, others = "") => {
  const b = Buffer.concat([Buffer.alloc(4), Buffer.from(`ftyp${brand}\0\0\0\0${others}`, "latin1")]);
  b.writeUInt32BE(b.length);
  return Buffer.concat([b, Buffer.alloc(64)]);
};
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);
const EXE = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(200)]);
const OLE = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(200)]);

describe("accepted files", () => {
  it("photos, also with another photo ending", async () => {
    assert.equal(await check(JPG, "a.jpg"), "image/jpg");
    assert.equal(await check(JPG, "a.png"), "image/jpg");
    assert.equal(await check(ftyp("heic", "mif1heic"), "IMG_1.HEIC"), "image/heic");
    assert.equal(await check(ftyp("mif1", "mif1heic"), "IMG_1.heic"), "image/heic");
  });
  it("videos of phones", async () => {
    assert.equal(await check(ftyp("isom", "mp42"), "v.mp4"), "video/mp4");
    assert.equal(await check(ftyp("qt  "), "v.mov"), "video/mov");
    assert.equal(await check(ftyp("3gp4"), "v.3gp"), "video/3gp");
  });
  it("documents", async () => {
    assert.equal(await check("%PDF-1.7\n", "a.pdf"), "document/pdf");
    assert.equal(await check(OLE, "old.xls"), "document/xls");
    assert.equal(await check("ስም,ቁጥር\n1,2", "a.csv"), "document/csv");
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("A").getCell("A1").value = 1;
    const xlsx = Buffer.from(await wb.xlsx.writeBuffer());
    assert.equal(await check(xlsx, "a.xlsx"), "document/xlsx");
    assert.equal(await check(xlsx, "a.zip"), null);
  });
});

describe("disguised files are refused", () => {
  for (const name of ["a.jpg", "a.pdf", "a.docx", "a.xls", "a.mp4", "a.txt", "a.exe"])
    it(`a program named ${name}`, async () => assert.equal(await check(EXE, name), null));
  for (const name of ["a.jpg", "a.pdf", "a.xls", "a.html", "a.svg"])
    it(`a web page named ${name}`, async () => assert.equal(await check("<html><script>1</script>", name), null));
  it("a web page that mentions %PDF-", async () => assert.equal(await check("<html>%PDF-", "a.html"), null));
  it("an ordinary ZIP named .docx", async () => assert.equal(await check(Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(100)]), "a.docx"), null));
  it("an empty or tiny file", async () => {
    assert.equal(await check("", "a.jpg"), null);
    assert.equal(await check("x", "a.pdf"), null);
  });
});

describe("how stored files are sent", () => {
  it("opens photos, videos and PDFs, downloads the rest", () => {
    assert.deepEqual(servedType("image/jpeg", "a.jpg"), { mime: "image/jpeg", inline: true });
    assert.deepEqual(servedType("application/octet-stream", "a.mov"), { mime: "video/quicktime", inline: true });
    assert.equal(servedType("text/plain", "a.txt").inline, false);
  });
  it("never sends an old file as a web page", () => {
    assert.deepEqual(servedType("text/html", "a.pdf"), { mime: "application/pdf", inline: true });
    assert.deepEqual(servedType("text/html", "a.html"), { mime: "application/octet-stream", inline: false });
    assert.deepEqual(servedType("image/svg+xml", "a.svg"), { mime: "application/octet-stream", inline: false });
  });
});
