#!/usr/bin/env node
/**
 * Sets up the teams of an inspection round from a CSV (license, team, members). Run with --dry-run first.
 *
 *   npm run import:round-teams -- "<file.csv>" --sector=<sector_node_id> --round="Round 2" --create-round --dry-run
 *   npm run import:round-teams -- "<file.csv>" --sector=<sector_node_id> --round="Round 2" --create-round
 *
 * Rules: services/roundTeamsImportService.js. Only adds teams, people and licenses to that round.
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
const fs = require("fs");
const db = require("../models");
const { importRoundTeams, summarizeRoundTeams } = require("../services/roundTeamsImportService");

async function main() {
  const args = process.argv.slice(2);
  const option = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) || undefined;
  const dryRun = args.includes("--dry-run");
  const file = args.find((a) => !a.startsWith("--"));
  const sectorId = option("sector");
  const round = option("round");
  if (!file || !sectorId || !round) {
    console.error('Usage: npm run import:round-teams -- "<file.csv>" --sector=<sector_node_id> --round="<name>" [--create-round] [--dry-run]');
    process.exit(1);
  }
  if (!fs.existsSync(file)) {
    console.error(`File not found: ${file}`);
    process.exit(1);
  }
  const result = await importRoundTeams(file, { sectorId, round, create: args.includes("--create-round"), dryRun });
  console.log(summarizeRoundTeams(result, { dryRun }));
  if (result.problems.length) process.exitCode = 1;
}

main()
  .then(() => db.sequelize.close())
  .catch(async (error) => {
    console.error("\nImport failed — nothing was saved.\n", error.message);
    await db.sequelize.close().catch(() => {});
    process.exit(1);
  });
