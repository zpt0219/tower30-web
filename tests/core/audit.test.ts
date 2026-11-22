import { describe, expect, it } from "vitest";
import raw from "../../data/tower/trial.json";
import {
  diffConfigs,
  formatDiffMarkdown,
  inspectTrialEconomy,
  runSpeciesBenchmark,
} from "../../src/core/audit";
import { validateConfig } from "../../src/core/config";
import { clone } from "../../src/core/math";

const config = validateConfig(raw, { allowUnknownEnemySpecies: false });

describe("Core Balance Audit & Diff Tools", () => {
  it("inspectTrialEconomy verifies 100 floors, 20 bosses, exact 25 souls for all 41 species, and zero integrity issues", () => {
    const report = inspectTrialEconomy(config);
    expect(report.floorCount).toBe(100);
    expect(report.bossCount).toBe(20);
    expect(report.speciesCount).toBe(41);
    expect(report.speciesWith25Souls).toBe(41);
    expect(report.soulAnomalies).toEqual([]);
    expect(report.issues).toEqual([]);
    expect(report.chapters).toHaveLength(5);
    expect(report.totalGold).toBeGreaterThan(10000);
    expect(report.totalPotionUnits).toBeGreaterThan(3000);
  });

  it("inspectTrialEconomy flags soul anomalies when enemy souls are modified", () => {
    const broken = clone(config);
    broken.Encounters[0]!.Enemies[0]!.Souls += 3;
    const report = inspectTrialEconomy(broken);
    expect(report.soulAnomalies.length).toBeGreaterThan(0);
    expect(report.issues.some((i) => i.includes("魂魄异常"))).toBe(true);
  });

  it("diffConfigs detects character, floor, skill, effect, and economy changes accurately", () => {
    const draft = clone(config);
    draft.Rules.Combatants.hero!.Base.Attack += 15;
    draft.Encounters[4]!.Gold += 100;
    draft.Encounters[4]!.Enemies[0]!.Health = 2.5;
    draft.Rules.Actions.swift!.Ratios[0] = 1.6;
    draft.Economy.InnBase = 50;
    draft.Economy.Offers[0]!.Price += 30;
    draft.Rules.Effects = { ...(draft.Rules.Effects ?? {}), HasteBonus: 0.45 };

    const diffs = diffConfigs(config, draft);
    const categories = new Set(diffs.map((d) => d.category));
    expect(categories.has("character")).toBe(true);
    expect(categories.has("floor")).toBe(true);
    expect(categories.has("skill")).toBe(true);
    expect(categories.has("effect")).toBe(true);
    expect(categories.has("economy")).toBe(true);

    const heroAtk = diffs.find(
      (d) => d.category === "character" && d.entityId === "hero" && d.fieldLabel.includes("攻击"),
    );
    expect(heroAtk).toBeDefined();
    expect(heroAtk?.before).toBe(config.Rules.Combatants.hero!.Base.Attack);
    expect(heroAtk?.after).toBe(draft.Rules.Combatants.hero!.Base.Attack);

    const md = formatDiffMarkdown(diffs);
    expect(md).toContain("共 7 项");
    expect(md).toContain("主角");
    expect(md).toContain("第5关");
  });

  it("diffConfigs returns empty list for identical configs", () => {
    expect(diffConfigs(config, clone(config))).toEqual([]);
  });

  it("runSpeciesBenchmark evaluates all 41 species at same level/rank with finite metrics and tier verdicts", () => {
    const report = runSpeciesBenchmark(config, { level: 25, rank: 5 });
    expect(report.level).toBe(25);
    expect(report.rank).toBe(5);
    expect(report.duelOpponents).toHaveLength(4);
    expect(report.rows).toHaveLength(41);
    for (let i = 0; i < report.rows.length; i++) {
      const row = report.rows[i]!;
      expect(Number.isFinite(row.powerScore)).toBe(true);
      expect(row.powerScore).toBeGreaterThan(0);
      expect(row.duelTotal).toBe(4);
      expect(row.duelWinRate).toBeGreaterThanOrEqual(0);
      expect(row.duelWinRate).toBeLessThanOrEqual(1);
      expect(["偏强", "正常", "偏弱"]).toContain(row.verdict);
      if (i > 0) {
        expect(report.rows[i - 1]!.powerScore).toBeGreaterThanOrEqual(row.powerScore);
      }
    }
  }, 30000);
});
