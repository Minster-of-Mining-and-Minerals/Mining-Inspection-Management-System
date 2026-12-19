"use strict";
/**
 * Teams of an inspection round from a CSV: one row per license with its team and the team's people.
 * Used by scripts/import-round-teams.js.
 *
 *   - Columns are found by their header: license number, Team, Member 1, Member 2 …; the others (company,
 *     location, security, travel) are only for reading and are not saved.
 *   - The round is found by name in the sector; with { create: true } it is added when it doesn't exist.
 *   - Only adds, and only inside that round: teams "Team <n>", their people and their licenses. Other
 *     rounds, inspections, companies, licenses and accounts are not changed. Running it again adds only
 *     what is missing.
 *   - All or nothing: a license or a person that isn't found, an inactive account, or someone listed in two
 *     teams stops the import, with the whole list of problems.
 *   - Schedules are not made here: add one in the app (Schedules) once the teams are checked.
 */
const fs = require("fs");
const db = require("../models");
const { splitCsvLine } = require("./licenseCsvImportService");
const { findUserForName } = require("./personMatchService");
const { addUserToTeam } = require("./teamMembershipService");

const numberKey = (s) => String(s || "").trim().replace(/\//g, "\\").replace(/\s+/g, "").toUpperCase();
const tidy = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const LICENSE_NUMBER = /^[A-Z]+[\\/][A-Z]+[\\/]/i;

/** [{ row, company, number, team, members[] }] from the CSV text. */
const readRoundTeamsCsv = (text) => {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).map(splitCsvLine);
  const head = lines.findIndex((c) => c.some((x) => /^team$/i.test(tidy(x))));
  if (head < 0) throw new Error('No "Team" column found.');
  const header = lines[head].map(tidy);
  const teamCol = header.findIndex((x) => /^team$/i.test(x));
  const memberCols = header.flatMap((x, i) => (/^member/i.test(x) ? [i] : []));
  const data = lines.slice(head + 1);
  // The license number column: by its header, else the first column whose values look like license numbers
  let numberCol = header.findIndex((x) => /license (no|number)|የፈቃድ ቁጥር/i.test(x));
  if (numberCol < 0) numberCol = header.findIndex((_x, i) => data.some((c) => LICENSE_NUMBER.test(tidy(c[i]))));
  if (numberCol < 0 || !memberCols.length) throw new Error("No license number or member columns found.");
  const companyCol = header.findIndex((x) => /company|የድርጅት/i.test(x));
  return data.flatMap((c, i) => {
    const number = tidy(c[numberCol]);
    if (!number) return [];
    return [{ row: head + i + 2, company: tidy(c[companyCol]), number, team: tidy(c[teamCol]).replace(/^team\s*/i, ""), members: memberCols.map((m) => tidy(c[m])).filter(Boolean) }];
  });
};

async function importRoundTeams(file, { sectorId, round: roundName, create = false, dryRun = false } = {}) {
  const { sequelize, SectorNode, InspectionRound, CompanyLicense, Company, Team, TeamMember, TeamLicense } = db;
  const rows = readRoundTeamsCsv(fs.readFileSync(file, "utf8"));
  if (!rows.length) throw new Error("The file has no licenses.");
  const problems = [];
  const notes = [];
  const stats = { rows: rows.length, roundCreated: false, teamsCreated: 0, membersAdded: 0, licensesAdded: 0, already: 0 };
  const t = await sequelize.transaction();
  try {
    const sector = await SectorNode.findByPk(sectorId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!sector) throw new Error("Sector not found.");
    const all = await InspectionRound.findAll({ where: { sector_node_id: sectorId }, order: [["number", "ASC"]], transaction: t });
    let round = all.find((r) => r.name.toLowerCase() === roundName.toLowerCase());
    if (!round) {
      if (!create) throw new Error(`${sector.name} has no round "${roundName}" (it has: ${all.map((r) => r.name).join(", ") || "none"}). Add --create-round to make it.`);
      round = await InspectionRound.create({ sector_node_id: sectorId, number: (all.at(-1)?.number ?? 0) + 1, name: roundName }, { transaction: t });
      stats.roundCreated = true;
    }
    if (round.status === "closed") throw new Error(`${round.name} is closed.`);

    /* ---- check everything first ---- */
    const licenses = await CompanyLicense.findAll({ where: { sector_node_id: sectorId }, include: [{ model: Company, as: "company", attributes: ["name", "is_active"] }], transaction: t });
    const byNumber = new Map(licenses.map((l) => [numberKey(l.license_number), l]));
    const teams = new Map(); // code → { people: Map(user id → user), licenses: [] }
    const teamOfPerson = new Map();
    const rowOfLicense = new Map();
    const people = new Map();
    for (const r of rows) {
      if (!r.team) {
        problems.push(`Row ${r.row}: ${r.number} has no team.`);
        continue;
      }
      if (!teams.has(r.team)) teams.set(r.team, { people: new Map(), licenses: [] });
      const team = teams.get(r.team);
      const license = byNumber.get(numberKey(r.number));
      if (!license) problems.push(`Row ${r.row}: license ${r.number} (${r.company}) is not in ${sector.name}.`);
      else if (rowOfLicense.has(license.license_id)) problems.push(`Row ${r.row}: license ${r.number} is also in row ${rowOfLicense.get(license.license_id)}.`);
      else {
        rowOfLicense.set(license.license_id, r.row);
        team.licenses.push(license);
        if (license.status !== "active" || !license.company?.is_active) notes.push(`${license.license_number} (${license.company?.name}) is not active: it gets no inspection task until it is.`);
      }
      for (const name of r.members) {
        const key = name.toLowerCase();
        if (!people.has(key)) people.set(key, await findUserForName(name, sectorId, t));
        const { user, how, candidates } = people.get(key);
        if (!user) {
          problems.push(`Row ${r.row}: ${candidates.length ? `several accounts could be ${name} (${candidates.map((u) => u.full_name).join(", ")})` : `no account for ${name}`}.`);
          continue;
        }
        if (how === "spelling") notes.push(`${name} in the file is the account ${user.full_name} (${user.email}).`);
        if (!user.is_active) problems.push(`Row ${r.row}: the account of ${user.full_name} is inactive.`);
        const other = teamOfPerson.get(user.user_id);
        if (other && other !== r.team) problems.push(`Row ${r.row}: ${user.full_name} is in Team ${other} and Team ${r.team}.`);
        teamOfPerson.set(user.user_id, r.team);
        team.people.set(user.user_id, user);
      }
    }
    for (const [code, team] of teams) if (!team.people.size) problems.push(`Team ${code} has no people in the file.`);

    /* ---- add what is missing ---- */
    if (!problems.length) {
      for (const [code, plan] of [...teams].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))) {
        let team = await Team.findOne({ where: { round_id: round.round_id, code }, transaction: t });
        if (!team) {
          team = await Team.create({ sector_node_id: sectorId, round_id: round.round_id, code, name: `Team ${code}` }, { transaction: t });
          stats.teamsCreated++;
        }
        plan.name = team.name;
        for (const user of plan.people.values()) {
          if (await TeamMember.count({ where: { team_id: team.team_id, user_id: user.user_id, left_on: null }, transaction: t })) {
            stats.already++;
            continue;
          }
          try {
            await addUserToTeam({ teamId: team.team_id, userId: user.user_id, role: "leader", transaction: t });
            stats.membersAdded++;
          } catch (error) {
            if (!error.status) throw error;
            problems.push(error.message);
          }
        }
        for (const license of plan.licenses) {
          const held = await TeamLicense.findOne({ where: { license_id: license.license_id }, include: [{ model: Team, as: "team", required: true, where: { round_id: round.round_id } }], transaction: t });
          if (held && held.team_id !== team.team_id) problems.push(`${license.license_number} is already with ${held.team.name} in ${round.name}.`);
          else if (held) stats.already++;
          else {
            await TeamLicense.create({ team_id: team.team_id, license_id: license.license_id }, { transaction: t });
            stats.licensesAdded++;
          }
        }
      }
    }

    const saved = !dryRun && !problems.length;
    if (saved) await t.commit();
    else await t.rollback();
    return {
      saved,
      stats,
      problems,
      notes: [...new Set(notes)],
      sector: sector.name,
      round: round.name,
      teams: [...teams].map(([code, x]) => ({ code, name: x.name ?? `Team ${code}`, people: [...x.people.values()].map((u) => u.full_name), licenses: x.licenses.length })),
    };
  } catch (error) {
    if (!t.finished) await t.rollback();
    throw error;
  }
}

const summarizeRoundTeams = (r, { dryRun = false } = {}) =>
  [
    r.problems.length ? `NOTHING WAS SAVED: ${r.problems.length} problem(s) to solve first.` : dryRun ? "DRY RUN — nothing was saved. This is what would be added:" : "Done. Added:",
    `  Sector: ${r.sector}`,
    `  Round:  ${r.round}${r.stats.roundCreated ? " (new)" : ""}`,
    ...(r.problems.length ? ["", ...r.problems.map((p) => `  ! ${p}`)] : []),
    "",
    ...r.teams.map((x) => `  ${x.name}: ${x.people.join(", ") || "no people"} — ${x.licenses} license(s)`),
    "",
    `  Licenses in the file: ${r.stats.rows}`,
    ...(r.problems.length ? [] : [`  Teams added: ${r.stats.teamsCreated}, people put in teams: ${r.stats.membersAdded}, licenses given to teams: ${r.stats.licensesAdded}${r.stats.already ? `, already there: ${r.stats.already}` : ""}`]),
    ...(r.notes.length ? ["", "  Notes:", ...r.notes.map((n) => `  - ${n}`)] : []),
    "",
    "Other rounds, inspections and accounts are not changed. No tasks are made: add a schedule for the round in the app.",
  ].join("\n");

module.exports = { importRoundTeams, summarizeRoundTeams, readRoundTeamsCsv };
