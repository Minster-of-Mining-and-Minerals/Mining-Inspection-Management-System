/**
 * Imports companies and licenses from a simple license CSV (a regional bureau's list), into one sector.
 * Used by `npm run import:license-csv` (scripts/import-license-csv.js).
 *
 * Expected columns (header on the first line, names as below, order free):
 *   Licence # | Full name (COMPANY NAME) | Phone | Licence type | Mineral | Status | Issue date | Expiry date | Duration (years)
 *
 * Rules
 *   - Add only: nothing that already exists is changed or deleted.
 *   - One company per name (case, spacing and punctuation ignored), within the sector.
 *   - A license number that already exists in the sector is skipped (left as it is); differences are reported.
 *   - A license number that appears twice in the file: the first row is used, the next ones are reported.
 *   - Every license is saved as "active" (the list's status is not used).
 *   - Phone "911113300" is saved as "0911113300"; empty or "0" means no phone.
 *   - Dates are day/month/year and saved as written; an expired date or a duration that does not
 *     match the dates is reported.
 *   - Optional region: each new license is linked to that region (no zone, woreda or map location).
 *   - All or nothing: one transaction; any error saves nothing.
 */
const fs = require("fs");
const db = require("../models");
const { parseMineralText } = require("../utils/mineralNames");
const { parseIssueDate, licenseTypeOf, writeReport } = require("./licenseImportService");

const HEADERS = {
  number: /^licen[cs]e\s*(#|no|number)/i,
  company: /^(full\s*name|company)/i,
  phone: /^phone/i,
  type: /^licen[cs]e\s*type/i,
  mineral: /^mineral/i,
  issued: /^issue/i,
  expires: /^expir/i,
  years: /^duration/i,
};

/** One CSV line into cells ("a,\"b,c\",d" → a | b,c | d). */
const splitCsvLine = (line) => {
  const cells = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") cells.push(cell), (cell = "");
    else cell += ch;
  }
  cells.push(cell);
  return cells.map((c) => c.replace(/\s+/g, " ").trim());
};

/** The CSV as rows of { line, number, company, phone, type, mineral, issued, expires, years }. */
const readLicenseCsv = (text) => {
  const lines = String(text).replace(/^﻿/, "").split(/\r?\n/);
  const header = splitCsvLine(lines[0] || "");
  const col = {};
  for (const [key, re] of Object.entries(HEADERS)) {
    const i = header.findIndex((h) => re.test(h));
    if (i < 0 && key !== "years" && key !== "phone") throw new Error(`Column not found: ${key} (header: ${header.join(" | ")})`);
    col[key] = i;
  }
  const rows = [];
  lines.slice(1).forEach((raw, i) => {
    if (!raw.trim()) return;
    const cells = splitCsvLine(raw);
    const get = (key) => (col[key] >= 0 ? cells[col[key]] || "" : "");
    rows.push({ line: i + 2, ...Object.fromEntries(Object.keys(HEADERS).map((k) => [k, get(k)])) });
  });
  return rows;
};

/** "911113300" → "0911113300"; "" / "0" → null. */
const phoneOf = (raw) => {
  const digits = String(raw || "").replace(/[^\d+]/g, "");
  if (!digits || /^0+$/.test(digits)) return null;
  return /^[79]\d{8}$/.test(digits) ? `0${digits}` : digits;
};

/** Whole years between two ISO dates (null when unknown). */
const yearsBetween = (from, to) => {
  if (!from || !to) return null;
  const [a, b] = [new Date(from), new Date(to)];
  return Math.round(((b - a) / (365.25 * 24 * 3600e3)) * 10) / 10;
};

/**
 * @param {string} file  path to the .csv
 * @param {{ sectorId: string, region?: string|null, dryRun?: boolean, reportDir?: string|null, today?: string }} options
 */
async function importLicenseCsv(file, { sectorId, region = null, dryRun = false, reportDir = null, today = new Date().toISOString().slice(0, 10) } = {}) {
  if (!sectorId) throw new Error("A sector is required (--sector=<sector_node_id>).");
  const rows = readLicenseCsv(fs.readFileSync(file, "utf8"));
  const { Company, CompanyLicense, Mineral, AdminArea, SectorNode, sequelize } = db;

  const sector = await SectorNode.findByPk(sectorId);
  if (!sector) throw new Error(`Sector not found: ${sectorId}`);
  const minerals = await Mineral.findAll({ where: { is_active: true }, raw: true });
  let regionArea = null;
  if (region) {
    regionArea = await AdminArea.findOne({ where: sequelize.where(sequelize.fn("lower", sequelize.col("name")), region.toLowerCase()), raw: true });
    if (!regionArea || regionArea.level !== "region") throw new Error(`Region not found: ${region}`);
  }

  const report = [];
  const note = (row, issue, detail) => report.push({ row: row.line, company: row.company, license: row.number, issue, detail });
  const stats = { rows: rows.length, companiesCreated: 0, companiesExisting: 0, licensesCreated: 0, licensesExisting: 0, duplicatesInFile: 0, skipped: 0 };

  const t = await sequelize.transaction();
  try {
    const companies = new Map();
    const seen = new Map();
    for (const row of rows) {
      if (!row.company) {
        stats.skipped++;
        note(row, "No company name", "Row skipped.");
        continue;
      }
      const number = row.number.trim().replace(/\//g, "\\").toUpperCase();
      if (!number) {
        stats.skipped++;
        note(row, "No license number", "Row skipped.");
        continue;
      }
      if (seen.has(number)) {
        stats.duplicatesInFile++;
        note(row, "License number twice in the file", `Same number as line ${seen.get(number).line} (${seen.get(number).company}); this line was not used.`);
        continue;
      }
      seen.set(number, row);

      const issued = parseIssueDate(row.issued).date;
      const expires = parseIssueDate(row.expires).date;
      const phone = phoneOf(row.phone);

      const existing = await CompanyLicense.findOne({ where: { license_number: number, sector_node_id: sectorId }, include: [{ model: Company, as: "company" }], transaction: t });
      if (existing) {
        stats.licensesExisting++;
        const diffs = [];
        if (Company.normalizeName(existing.company?.name) !== Company.normalizeName(row.company)) diffs.push(`name "${existing.company?.name}"`);
        if (issued && existing.issued_on !== issued) diffs.push(`issued ${existing.issued_on || "—"} (file ${issued})`);
        if (expires && existing.expires_on !== expires) diffs.push(`expires ${existing.expires_on || "—"} (file ${expires})`);
        note(row, "Already in the system", `Left unchanged.${diffs.length ? ` In the system: ${diffs.join("; ")}.` : ""}`);
        continue;
      }

      const type = licenseTypeOf(row.type);
      if (!type) {
        stats.skipped++;
        note(row, "Unknown license type", `"${row.type}" is not Exploration or Mining; row skipped.`);
        continue;
      }

      // ----- company -----
      const key = Company.normalizeName(row.company);
      let company = companies.get(key);
      if (!company) {
        company = await Company.findOne({ where: { name_normalized: key, sector_node_id: sectorId }, transaction: t });
        if (company) stats.companiesExisting++;
        else {
          company = await Company.create({ name: row.company, phone, sector_node_id: sectorId }, { transaction: t });
          stats.companiesCreated++;
        }
        companies.set(key, company);
      } else if (phone && company.phone && phone !== company.phone) {
        note(row, "Other phone for the same company", `Company phone stays ${company.phone}; this line has ${phone}.`);
      }

      // ----- license -----
      const { matched, unknown } = parseMineralText(row.mineral, minerals);
      if (unknown.length) note(row, "Mineral not recognised", unknown.join(", "));
      const license = await CompanyLicense.create(
        {
          company_id: company.company_id,
          sector_node_id: sectorId,
          license_number: number,
          license_type: type,
          mineral_text: row.mineral || null,
          issued_on: issued,
          expires_on: expires,
          status: "active",
          location_source: regionArea ? "list" : null,
        },
        { transaction: t },
      );
      stats.licensesCreated++;
      if (matched.length) await license.setMinerals(matched.map((m) => m.mineral_id), { transaction: t });
      if (regionArea) await license.setAreas([regionArea.area_id], { transaction: t });

      // ----- things to check by hand -----
      if (row.issued && !issued) note(row, "Issue date not read", `"${row.issued}"`);
      if (row.expires && !expires) note(row, "Expiry date not read", `"${row.expires}"`);
      if (expires && expires < today) note(row, "Expiry date has passed", `Expires ${expires}; saved as active.`);
      const years = yearsBetween(issued, expires);
      if (row.years && years != null && Math.abs(years - Number(row.years)) > 0.1) note(row, "Duration does not match the dates", `Duration ${row.years} years, dates are ${years} years apart.`);
      if (!phone) note(row, "No phone", "");
    }

    if (dryRun) await t.rollback();
    else await t.commit();
  } catch (error) {
    if (!t.finished) await t.rollback();
    throw error;
  }

  const reportFile = reportDir && report.length ? writeReport(report, { dryRun, reportDir, name: "license-csv-import" }) : null;
  return { stats, report, reportFile, sector: sector.name, region: regionArea?.name || null };
}

/** Console summary. */
const summarizeCsv = ({ stats, report, reportFile, sector, region }, { dryRun = false } = {}) => {
  const byIssue = report.reduce((acc, x) => ((acc[x.issue] = (acc[x.issue] || 0) + 1), acc), {});
  return [
    dryRun ? "DRY RUN — nothing was saved." : "License CSV imported.",
    `  Sector:                 ${sector}${region ? `  (licenses linked to region ${region})` : ""}`,
    `  Rows read:              ${stats.rows}`,
    `  Companies created:      ${stats.companiesCreated}  (already there: ${stats.companiesExisting})`,
    `  Licenses created:       ${stats.licensesCreated}  (already there, left unchanged: ${stats.licensesExisting})`,
    `  Same number twice:      ${stats.duplicatesInFile}`,
    `  Rows skipped:           ${stats.skipped}`,
    `  To review: ${report.length}${report.length ? " " + JSON.stringify(byIssue) : ""}`,
    ...report.filter((x) => x.issue !== "No phone").map((x) => `    line ${x.row}  ${x.license}  ${x.company} — ${x.issue}${x.detail ? `: ${x.detail}` : ""}`),
    ...(reportFile ? [`  Report: ${reportFile}`] : []),
  ].join("\n");
};

module.exports = { importLicenseCsv, summarizeCsv, readLicenseCsv, splitCsvLine, phoneOf };
