#!/usr/bin/env node
/**
 * Adds companies and licenses from a simple license CSV (e.g. a regional bureau's list) to one sector.
 * Only adds: existing licenses are skipped and never changed. Always run with --dry-run first.
 *
 *   npm run import:license-csv -- "<file.csv>" --sector=<sector_node_id> [--region=Afar] --dry-run
 *   npm run import:license-csv -- "<file.csv>" --sector=<sector_node_id> [--region=Afar]
 *
 * --region links every new license to that region (optional).
 * Columns and rules: services/licenseCsvImportService.js. A report (.csv) is written to reports/.
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
const fs = require("fs");
const db = require("../models");
const { importLicenseCsv, summarizeCsv } = require("../services/licenseCsvImportService");

async function main() {
  const args = process.argv.slice(2);
  const option = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) || undefined;
  const dryRun = args.includes("--dry-run");
  const file = args.find((a) => !a.startsWith("--"));
  const sectorId = option("sector");
  if (!file || !sectorId) {
    console.error('Usage: npm run import:license-csv -- "<file.csv>" --sector=<sector_node_id> [--region=<name>] [--dry-run]');
    process.exit(1);
  }
  if (!fs.existsSync(file)) {
    console.error(`File not found: ${file}`);
    process.exit(1);
  }
  console.log(`Importing ${file}${dryRun ? " (dry run)" : ""}\n`);
  const result = await importLicenseCsv(file, { sectorId, region: option("region"), dryRun, reportDir: path.join(__dirname, "..", "reports") });
  console.log(summarizeCsv(result, { dryRun }));
}

main()
  .then(() => db.sequelize.close())
  .catch(async (error) => {
    console.error("\nImport failed — nothing was saved.\n", error.message);
    await db.sequelize.close().catch(() => {});
    process.exit(1);
  });
