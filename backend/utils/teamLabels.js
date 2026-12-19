"use strict";
/**
 * Every round has its own "Team 1", and so has every sector. In a list where the same team name comes
 * up more than once, say which sector and which round each one is: "Team 1 · GIE", "Team 1 · Round 2".
 *   rows: [{ team_id, [nameKey], sector_name?, round_name? }] (changed in place)
 */
const labelRepeatedTeams = (rows, nameKey = "name") => {
  for (const extra of ["sector_name", "round_name"]) {
    const groups = new Map();
    for (const t of rows) if (t.team_id ?? t.id) groups.set(t[nameKey], [...(groups.get(t[nameKey]) || []), t]);
    for (const group of groups.values()) {
      if (group.length < 2 || new Set(group.map((t) => t[extra])).size < 2) continue;
      for (const t of group) if (t[extra]) t[nameKey] = `${t[nameKey]} · ${t[extra]}`;
    }
  }
  return rows;
};

module.exports = { labelRepeatedTeams };
