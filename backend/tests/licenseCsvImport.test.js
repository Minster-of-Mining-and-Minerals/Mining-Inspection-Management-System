const test = require("node:test");
const assert = require("node:assert");
const { splitCsvLine, readLicenseCsv, phoneOf } = require("../services/licenseCsvImportService");

test("splitCsvLine keeps commas inside quotes", () => {
  assert.deepStrictEqual(splitCsvLine('734/18,"Mohammed,Ali,Ali and friends",933506538'), ["734/18", "Mohammed,Ali,Ali and friends", "933506538"]);
  assert.deepStrictEqual(splitCsvLine('a,"say ""hi""",,b'), ["a", 'say "hi"', "", "b"]);
});

test("readLicenseCsv maps the columns by header name", () => {
  const rows = readLicenseCsv(
    "﻿Licence #,Full name (COMPANY NAME),Phone,Licence type,Mineral,Status,Issue date,Expiry date,Duration (years)\r\n" +
      '824/19,"Abdela, Humed & Friends",911113300,Mining,Gold,new,04/12/2026,04/12/2036,10\r\n\r\n',
  );
  assert.strictEqual(rows.length, 1);
  assert.deepStrictEqual(rows[0], { line: 2, number: "824/19", company: "Abdela, Humed & Friends", phone: "911113300", type: "Mining", mineral: "Gold", issued: "04/12/2026", expires: "04/12/2036", years: "10" });
});

test("readLicenseCsv refuses a file without a needed column", () => {
  assert.throws(() => readLicenseCsv("Name,Phone\nx,1"), /Column not found/);
});

test("phoneOf adds the leading 0 and drops empty phones", () => {
  assert.strictEqual(phoneOf("911113300"), "0911113300");
  assert.strictEqual(phoneOf("0911113300"), "0911113300");
  assert.strictEqual(phoneOf("0"), null);
  assert.strictEqual(phoneOf(""), null);
});
