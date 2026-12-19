"use strict";
/** Inspection rounds: the rules that need no database (services/roundService.js), and reading the round teams CSV. */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { describeRound, isTaskHidden, visibleTasksSql, isShown, assertOpen } = require("../services/roundService");
const { labelRepeatedTeams } = require("../utils/teamLabels");
const { readRoundTeamsCsv } = require("../services/roundTeamsImportService");

const round = (number, o = {}) => ({ number, name: `Round ${number}`, status: "open", show_finished: true, ...o });

describe("which round is current", () => {
  it("the newest round with inspections is current; older are previous, newer have not started", () => {
    assert.equal(describeRound(round(1), 2).state, "previous");
    assert.equal(describeRound(round(2), 2).state, "current");
    assert.equal(describeRound(round(3), 2).state, "not_started");
    assert.equal(describeRound(round(1), undefined).state, "not_started");
    assert.equal(describeRound(round(2, { status: "closed" }), 2).state, "closed");
  });
  it("the switch only hides in previous rounds", () => {
    const off = { show_finished: false };
    assert.equal(describeRound(round(1, off), 2).hides_finished, true);
    assert.equal(describeRound(round(2, off), 2).hides_finished, false);
    assert.equal(describeRound(round(2, { ...off, status: "closed" }), 2).hides_finished, false);
    assert.equal(describeRound(round(1), 2).hides_finished, false);
  });
});

describe("what a team sees of a round that hides finished inspections", () => {
  const open = { status: "open", hides_finished: true };
  const closed = { status: "closed", hides_finished: true };
  it("work still to do stays until the round is closed", () => {
    assert.equal(isTaskHidden(open, { status: "todo" }, false), false);
    assert.equal(isTaskHidden(open, { status: "in_progress" }, false), false);
    assert.equal(isTaskHidden(closed, { status: "in_progress" }, false), true);
  });
  it("submitted ones are hidden, except while sections are open for update", () => {
    assert.equal(isTaskHidden(open, { status: "submitted" }, false), true);
    assert.equal(isTaskHidden(open, { status: "submitted" }, true), false);
    assert.equal(isTaskHidden(closed, { status: "submitted" }, true), false);
  });
  it("nothing is hidden otherwise", () => {
    assert.equal(isTaskHidden({ status: "closed", hides_finished: false }, { status: "submitted" }, false), false);
  });
  it("a closed round with everything hidden is not offered to choose", () => {
    assert.equal(isShown({ round: closed }), false);
    assert.equal(isShown({ round: open }), true);
  });
  it("the list condition follows the same rule, and no team means no inspections", () => {
    const id = "c1934d0d-b316-406f-a599-e6282b08ad4b";
    assert.equal(visibleTasksSql([], "i"), "FALSE");
    assert.equal(visibleTasksSql([{ team_id: id, round: { hides_finished: false } }], "i"), `(i.team_id = '${id}')`);
    assert.match(visibleTasksSql([{ team_id: id, round: open }], "i"), /i\.status <> 'submitted' OR/);
    assert.doesNotMatch(visibleTasksSql([{ team_id: id, round: closed }], "i"), /i\.status <> 'submitted'/);
  });
});

it("a closed round can't be changed", () => {
  assert.throws(() => assertOpen(round(1, { status: "closed" })), { status: 409 });
  assert.doesNotThrow(() => assertOpen(round(1)));
});

it("repeated team names say which sector or round", () => {
  const names = labelRepeatedTeams([
    { team_id: "a", name: "Team 1", sector_name: "GIE", round_name: "Round 1" },
    { team_id: "b", name: "Team 1", sector_name: "MoM", round_name: "Round 1" },
    { team_id: "c", name: "Team 1", sector_name: "MoM", round_name: "Round 2" },
    { team_id: "d", name: "Team 2", sector_name: "MoM", round_name: "Round 1" },
    { team_id: null, name: "No team" },
  ]).map((t) => t.name);
  assert.deepEqual(names, ["Team 1 · GIE", "Team 1 · MoM · Round 1", "Team 1 · MoM · Round 2", "Team 2", "No team"]);
});

it("reads the round teams CSV", () => {
  const rows = readRoundTeamsCsv('No,የድርጅት ስም ,የፈቃድ ቁጥር,Team,Member 1,Member 2,\r\n1,"A, B PLC",MOM\\EL\\1\\2023,1,Abel  One,Biruk Two,\r\n2,C PLC,MOM\\EL\\2\\2023,Team 1,,,\r\n,,,,,,\r\n');
  assert.deepEqual(rows, [
    { row: 2, company: "A, B PLC", number: "MOM\\EL\\1\\2023", team: "1", members: ["Abel One", "Biruk Two"] },
    { row: 3, company: "C PLC", number: "MOM\\EL\\2\\2023", team: "1", members: [] },
  ]);
});
