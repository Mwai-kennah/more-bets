"use strict";

function roundOdds(value) {
  return Math.max(1.03, Math.min(45, Math.round(value * 100) / 100));
}

function clampProb(p, min = 0.03, max = 0.96) {
  return Math.max(min, Math.min(max, p));
}

function buildFootballMarkets(baseHomeProb, baseDrawProb, homeScore, awayScore, minute) {
  const remaining = Math.max(0.08, (90 - minute) / 90);
  const diff = homeScore - awayScore;
  const totalGoals = homeScore + awayScore;

  let homeP = baseHomeProb;
  let drawP = baseDrawProb;
  let awayP = Math.max(0.06, 1 - homeP - drawP);

  if (diff !== 0) {
    const leadWeight = (1 - remaining) * 0.55 + Math.min(3, Math.abs(diff)) * 0.14;
    if (diff > 0) {
      homeP = Math.min(0.92, homeP + leadWeight);
      drawP = Math.max(0.05, drawP * (1 - leadWeight * 0.75));
      awayP = Math.max(0.03, 1 - homeP - drawP);
    } else {
      awayP = Math.min(0.92, awayP + leadWeight);
      drawP = Math.max(0.05, drawP * (1 - leadWeight * 0.75));
      homeP = Math.max(0.03, 1 - awayP - drawP);
    }
  } else if (minute > 0) {
    const drawBoost = (1 - remaining) * 0.25;
    drawP = Math.min(0.75, drawP + drawBoost);
    const scale = (1 - drawP) / Math.max(0.05, homeP + awayP);
    homeP *= scale;
    awayP *= scale;
  }

  const margin = 1.06;
  const odd1 = roundOdds(1 / (homeP * margin));
  const oddX = roundOdds(1 / (drawP * margin));
  const odd2 = roundOdds(1 / (awayP * margin));

  const dc1X = roundOdds(1 / (Math.min(0.95, homeP + drawP) * 1.05));
  const dc12 = roundOdds(1 / (Math.min(0.95, homeP + awayP) * 1.05));
  const dcX2 = roundOdds(1 / (Math.min(0.95, drawP + awayP) * 1.05));

  // Draw No Bet probabilities
  const dnbSum = Math.max(0.05, homeP + awayP);
  const dnbHome = roundOdds(1 / ((homeP / dnbSum) * 1.05));
  const dnbAway = roundOdds(1 / ((awayP / dnbSum) * 1.05));

  // Goal totals
  const expectedFinal = totalGoals + 2.55 * remaining;
  const over15Prob = totalGoals >= 2
    ? 0.96
    : clampProb(0.65 + (expectedFinal - 1.5) * 0.22, 0.12, 0.94);
  const under15Prob = clampProb(1 - over15Prob, 0.04, 0.95);

  const over25Prob = totalGoals >= 3
    ? 0.96
    : clampProb(0.5 + (expectedFinal - 2.5) * 0.24, 0.07, 0.92);
  const under25Prob = clampProb(1 - over25Prob, 0.04, 0.95);

  const over35Prob = totalGoals >= 4
    ? 0.96
    : clampProb(0.28 + (expectedFinal - 3.5) * 0.2, 0.05, 0.88);
  const under35Prob = clampProb(1 - over35Prob, 0.05, 0.96);

  // Team goal totals (Over/Under 1.5)
  const homeExp = homeScore + 1.45 * remaining * (0.65 + homeP);
  const awayExp = awayScore + 1.15 * remaining * (0.65 + awayP);
  const homeO15Prob = homeScore >= 2 ? 0.96 : clampProb(0.42 + (homeExp - 1.5) * 0.25, 0.08, 0.9);
  const awayO15Prob = awayScore >= 2 ? 0.96 : clampProb(0.36 + (awayExp - 1.5) * 0.25, 0.07, 0.9);

  // Both teams to score (GG/NG)
  let bttsYesProb;
  if (homeScore > 0 && awayScore > 0) {
    bttsYesProb = 0.96;
  } else if (homeScore > 0 || awayScore > 0) {
    bttsYesProb = clampProb(0.22 + remaining * 0.55, 0.12, 0.84);
  } else {
    bttsYesProb = clampProb(0.14 + remaining * 0.44, 0.1, 0.68);
  }
  const bttsNoProb = clampProb(1 - bttsYesProb, 0.04, 0.95);

  return [
    {
      key: "1X2",
      category: "main",
      name: "Match Result (1X2)",
      selections: [
        { key: "1", label: "Home (1)", shortLabel: "1", odds: odd1 },
        { key: "X", label: "Draw (X)", shortLabel: "X", odds: oddX },
        { key: "2", label: "Away (2)", shortLabel: "2", odds: odd2 }
      ]
    },
    {
      key: "OU_25",
      category: "goals",
      name: "Over / Under 2.5 Goals",
      selections: [
        { key: "over_2.5", label: "Over 2.5", shortLabel: "O 2.5", odds: roundOdds(1 / (over25Prob * 1.05)) },
        { key: "under_2.5", label: "Under 2.5", shortLabel: "U 2.5", odds: roundOdds(1 / (under25Prob * 1.05)) }
      ]
    },
    {
      key: "BTTS",
      category: "goals",
      name: "Both Teams To Score (GG / NG)",
      selections: [
        { key: "gg", label: "GG (Yes)", shortLabel: "GG", odds: roundOdds(1 / (bttsYesProb * 1.05)) },
        { key: "ng", label: "NG (No)", shortLabel: "NG", odds: roundOdds(1 / (bttsNoProb * 1.05)) }
      ]
    },
    {
      key: "DOUBLE_CHANCE",
      category: "main",
      name: "Double Chance",
      selections: [
        { key: "1X", label: "1X (Home/Draw)", shortLabel: "1X", odds: dc1X },
        { key: "12", label: "12 (Home/Away)", shortLabel: "12", odds: dc12 },
        { key: "X2", label: "X2 (Draw/Away)", shortLabel: "X2", odds: dcX2 }
      ]
    },
    {
      key: "OU_15",
      category: "goals",
      name: "Over / Under 1.5 Goals",
      selections: [
        { key: "over_1.5", label: "Over 1.5", shortLabel: "O 1.5", odds: roundOdds(1 / (over15Prob * 1.05)) },
        { key: "under_1.5", label: "Under 1.5", shortLabel: "U 1.5", odds: roundOdds(1 / (under15Prob * 1.05)) }
      ]
    },
    {
      key: "OU_35",
      category: "goals",
      name: "Over / Under 3.5 Goals",
      selections: [
        { key: "over_3.5", label: "Over 3.5", shortLabel: "O 3.5", odds: roundOdds(1 / (over35Prob * 1.05)) },
        { key: "under_3.5", label: "Under 3.5", shortLabel: "U 3.5", odds: roundOdds(1 / (under35Prob * 1.05)) }
      ]
    },
    {
      key: "DNB",
      category: "main",
      name: "Draw No Bet (DNB)",
      selections: [
        { key: "1", label: "Home (DNB)", shortLabel: "1 DNB", odds: dnbHome },
        { key: "2", label: "Away (DNB)", shortLabel: "2 DNB", odds: dnbAway }
      ]
    },
    {
      key: "HOME_OU_15",
      category: "goals",
      name: "Home Team Goals Over / Under 1.5",
      selections: [
        { key: "over_1.5", label: "Home O 1.5", shortLabel: "H O1.5", odds: roundOdds(1 / (homeO15Prob * 1.06)) },
        { key: "under_1.5", label: "Home U 1.5", shortLabel: "H U1.5", odds: roundOdds(1 / ((1 - homeO15Prob) * 1.06)) }
      ]
    },
    {
      key: "AWAY_OU_15",
      category: "goals",
      name: "Away Team Goals Over / Under 1.5",
      selections: [
        { key: "over_1.5", label: "Away O 1.5", shortLabel: "A O1.5", odds: roundOdds(1 / (awayO15Prob * 1.06)) },
        { key: "under_1.5", label: "Away U 1.5", shortLabel: "A U1.5", odds: roundOdds(1 / ((1 - awayO15Prob) * 1.06)) }
      ]
    },
    {
      key: "COMBO_1X2_OU25",
      category: "combos",
      name: "1X2 & Over / Under 2.5",
      selections: [
        { key: "1_over_2.5", label: "1 & O 2.5", shortLabel: "1 & O2.5", odds: roundOdds(1 / (clampProb(homeP * over25Prob * 1.08) * 1.08)) },
        { key: "1_under_2.5", label: "1 & U 2.5", shortLabel: "1 & U2.5", odds: roundOdds(1 / (clampProb(homeP * under25Prob * 0.95) * 1.08)) },
        { key: "X_over_2.5", label: "X & O 2.5", shortLabel: "X & O2.5", odds: roundOdds(1 / (clampProb(drawP * over25Prob * 0.55) * 1.08)) },
        { key: "X_under_2.5", label: "X & U 2.5", shortLabel: "X & U2.5", odds: roundOdds(1 / (clampProb(drawP * under25Prob * 1.25) * 1.08)) },
        { key: "2_over_2.5", label: "2 & O 2.5", shortLabel: "2 & O2.5", odds: roundOdds(1 / (clampProb(awayP * over25Prob * 1.08) * 1.08)) },
        { key: "2_under_2.5", label: "2 & U 2.5", shortLabel: "2 & U2.5", odds: roundOdds(1 / (clampProb(awayP * under25Prob * 0.95) * 1.08)) }
      ]
    },
    {
      key: "COMBO_1X2_BTTS",
      category: "combos",
      name: "1X2 & Both Teams To Score",
      selections: [
        { key: "1_gg", label: "1 & GG", shortLabel: "1 & GG", odds: roundOdds(1 / (clampProb(homeP * bttsYesProb) * 1.08)) },
        { key: "1_ng", label: "1 & NG", shortLabel: "1 & NG", odds: roundOdds(1 / (clampProb(homeP * bttsNoProb) * 1.08)) },
        { key: "X_gg", label: "X & GG", shortLabel: "X & GG", odds: roundOdds(1 / (clampProb(drawP * bttsYesProb * 0.9) * 1.08)) },
        { key: "X_ng", label: "X & NG", shortLabel: "X & NG", odds: roundOdds(1 / (clampProb(drawP * bttsNoProb * 1.1) * 1.08)) },
        { key: "2_gg", label: "2 & GG", shortLabel: "2 & GG", odds: roundOdds(1 / (clampProb(awayP * bttsYesProb) * 1.08)) },
        { key: "2_ng", label: "2 & NG", shortLabel: "2 & NG", odds: roundOdds(1 / (clampProb(awayP * bttsNoProb) * 1.08)) }
      ]
    },
    {
      key: "ODD_EVEN",
      category: "goals",
      name: "Total Goals Odd / Even",
      selections: [
        { key: "odd", label: "Odd Goals", shortLabel: "Odd", odds: 1.92 },
        { key: "even", label: "Even Goals", shortLabel: "Even", odds: 1.88 }
      ]
    }
  ];
}

function buildBasketballMarkets(baseHomeProb, homeScore, awayScore, minute) {
  const remaining = Math.max(0.06, (48 - minute) / 48);
  const diff = homeScore - awayScore;
  const homeP = clampProb(baseHomeProb + diff * (0.015 + (1 - remaining) * 0.02), 0.06, 0.94);
  const awayP = clampProb(1 - homeP, 0.06, 0.94);
  const projectedTotal = homeScore + awayScore + remaining * 218;
  const over218Prob = clampProb(0.5 + (projectedTotal - 218.5) * 0.025, 0.1, 0.9);
  const over205Prob = clampProb(0.5 + (projectedTotal - 205.5) * 0.025, 0.14, 0.92);
  const hcapHomeProb = clampProb(homeP - 0.11, 0.08, 0.9);

  return [
    {
      key: "WINNER",
      category: "main",
      name: "Match Winner (Incl. OT)",
      selections: [
        { key: "1", label: "Home (1)", shortLabel: "1", odds: roundOdds(1 / (homeP * 1.05)) },
        { key: "2", label: "Away (2)", shortLabel: "2", odds: roundOdds(1 / (awayP * 1.05)) }
      ]
    },
    {
      key: "TOTAL_PTS_218",
      category: "goals",
      name: "Total Points Over / Under 218.5",
      selections: [
        { key: "over_218.5", label: "Over 218.5", shortLabel: "O 218.5", odds: roundOdds(1 / (over218Prob * 1.05)) },
        { key: "under_218.5", label: "Under 218.5", shortLabel: "U 218.5", odds: roundOdds(1 / ((1 - over218Prob) * 1.05)) }
      ]
    },
    {
      key: "TOTAL_PTS_205",
      category: "goals",
      name: "Total Points Over / Under 205.5",
      selections: [
        { key: "over_205.5", label: "Over 205.5", shortLabel: "O 205.5", odds: roundOdds(1 / (over205Prob * 1.05)) },
        { key: "under_205.5", label: "Under 205.5", shortLabel: "U 205.5", odds: roundOdds(1 / ((1 - over205Prob) * 1.05)) }
      ]
    },
    {
      key: "HANDICAP_HOME_45",
      category: "main",
      name: "Point Spread (-4.5 / +4.5)",
      selections: [
        { key: "home_-4.5", label: "Home -4.5", shortLabel: "1 (-4.5)", odds: roundOdds(1 / (hcapHomeProb * 1.06)) },
        { key: "away_+4.5", label: "Away +4.5", shortLabel: "2 (+4.5)", odds: roundOdds(1 / ((1 - hcapHomeProb) * 1.06)) }
      ]
    },
    {
      key: "ODD_EVEN",
      category: "goals",
      name: "Total Points Odd / Even",
      selections: [
        { key: "odd", label: "Odd Points", shortLabel: "Odd", odds: 1.90 },
        { key: "even", label: "Even Points", shortLabel: "Even", odds: 1.90 }
      ]
    }
  ];
}

function buildTennisMarkets(baseHomeProb, homeScore, awayScore) {
  const diff = homeScore - awayScore;
  const homeP = clampProb(baseHomeProb + diff * 0.22, 0.08, 0.92);
  const awayP = clampProb(1 - homeP, 0.08, 0.92);
  const overSetsProb = homeScore === 1 && awayScore === 1 ? 0.96 : 0.44;
  const p1Straight = awayScore > 0 ? 0.03 : clampProb(homeP * (1 - overSetsProb) * 1.1, 0.06, 0.85);
  const p2Straight = homeScore > 0 ? 0.03 : clampProb(awayP * (1 - overSetsProb) * 1.1, 0.06, 0.85);

  return [
    {
      key: "WINNER",
      category: "main",
      name: "Match Winner",
      selections: [
        { key: "1", label: "Player 1 (1)", shortLabel: "1", odds: roundOdds(1 / (homeP * 1.05)) },
        { key: "2", label: "Player 2 (2)", shortLabel: "2", odds: roundOdds(1 / (awayP * 1.05)) }
      ]
    },
    {
      key: "TOTAL_SETS_25",
      category: "goals",
      name: "Total Sets Over / Under 2.5",
      selections: [
        { key: "over_2.5", label: "Over 2.5 Sets", shortLabel: "O 2.5", odds: roundOdds(1 / (overSetsProb * 1.05)) },
        { key: "under_2.5", label: "Under 2.5 Sets", shortLabel: "U 2.5", odds: roundOdds(1 / ((1 - overSetsProb) * 1.05)) }
      ]
    },
    {
      key: "STRAIGHT_SETS",
      category: "combos",
      name: "Set Betting (Straight Sets)",
      selections: [
        { key: "p1_2_0", label: "Player 1 (2-0)", shortLabel: "P1 2-0", odds: roundOdds(1 / (p1Straight * 1.07)) },
        { key: "p2_2_0", label: "Player 2 (2-0)", shortLabel: "P2 2-0", odds: roundOdds(1 / (p2Straight * 1.07)) },
        { key: "three_sets", label: "3 Sets Played", shortLabel: "3 Sets", odds: roundOdds(1 / (overSetsProb * 1.07)) }
      ]
    }
  ];
}

function buildRugbyMarkets(baseHomeProb, baseDrawProb, homeScore, awayScore, minute) {
  const remaining = Math.max(0.08, (80 - minute) / 80);
  const diff = homeScore - awayScore;
  const homeP = clampProb(baseHomeProb + diff * (0.018 + (1 - remaining) * 0.018), 0.06, 0.92);
  const drawP = clampProb(baseDrawProb * (diff === 0 ? 1.15 : 0.45), 0.03, 0.2);
  const awayP = clampProb(1 - homeP - drawP, 0.05, 0.9);
  const total = homeScore + awayScore;
  const expectedFinal = total + remaining * 40;
  const overProb = clampProb(0.5 + (expectedFinal - 38.5) * 0.04, 0.1, 0.92);
  const hcapProb = clampProb(homeP - 0.12, 0.08, 0.9);

  return [
    {
      key: "1X2",
      category: "main",
      name: "Match Result (1X2)",
      selections: [
        { key: "1", label: "Home (1)", shortLabel: "1", odds: roundOdds(1 / (homeP * 1.06)) },
        { key: "X", label: "Draw (X)", shortLabel: "X", odds: roundOdds(1 / (drawP * 1.06)) },
        { key: "2", label: "Away (2)", shortLabel: "2", odds: roundOdds(1 / (awayP * 1.06)) }
      ]
    },
    {
      key: "TOTAL_PTS_38",
      category: "goals",
      name: "Total Points Over / Under 38.5",
      selections: [
        { key: "over_38.5", label: "Over 38.5", shortLabel: "O 38.5", odds: roundOdds(1 / (overProb * 1.05)) },
        { key: "under_38.5", label: "Under 38.5", shortLabel: "U 38.5", odds: roundOdds(1 / ((1 - overProb) * 1.05)) }
      ]
    },
    {
      key: "DOUBLE_CHANCE",
      category: "main",
      name: "Double Chance",
      selections: [
        { key: "1X", label: "1X", shortLabel: "1X", odds: roundOdds(1 / (Math.min(0.95, homeP + drawP) * 1.05)) },
        { key: "12", label: "12", shortLabel: "12", odds: roundOdds(1 / (Math.min(0.95, homeP + awayP) * 1.05)) },
        { key: "X2", label: "X2", shortLabel: "X2", odds: roundOdds(1 / (Math.min(0.95, drawP + awayP) * 1.05)) }
      ]
    },
    {
      key: "HANDICAP_HOME_65",
      category: "main",
      name: "Handicap (-6.5 / +6.5)",
      selections: [
        { key: "home_-6.5", label: "Home -6.5", shortLabel: "1 (-6.5)", odds: roundOdds(1 / (hcapProb * 1.06)) },
        { key: "away_+6.5", label: "Away +6.5", shortLabel: "2 (+6.5)", odds: roundOdds(1 / ((1 - hcapProb) * 1.06)) }
      ]
    }
  ];
}

function buildMarketsForFixture(fixture) {
  if (fixture.sport === "football") {
    return buildFootballMarkets(
      fixture.baseHomeProb,
      fixture.baseDrawProb,
      fixture.homeScore,
      fixture.awayScore,
      fixture.minute
    );
  }
  if (fixture.sport === "basketball") {
    return buildBasketballMarkets(
      fixture.baseHomeProb,
      fixture.homeScore,
      fixture.awayScore,
      fixture.minute
    );
  }
  if (fixture.sport === "tennis") {
    return buildTennisMarkets(
      fixture.baseHomeProb,
      fixture.homeScore,
      fixture.awayScore
    );
  }
  return buildRugbyMarkets(
    fixture.baseHomeProb,
    fixture.baseDrawProb || 0.06,
    fixture.homeScore,
    fixture.awayScore,
    fixture.minute
  );
}

module.exports = {
  buildMarketsForFixture,
  roundOdds
};
