import { describe, expect, it } from "vitest";
import raw from "../../data/tower/trial.json";
import {
  PRESET_META_POOLS,
  diffConfigs,
  formatDiffMarkdown,
  inspectTrialEconomy,
  runSpeciesBenchmark,
  runSymmetricMatchup,
  runTierMetaMatrix,
} from "../../src/core/audit";
import { validateConfig } from "../../src/core/config";
import { TowerEngine } from "../../src/core/engine";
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

  it("runSpeciesBenchmark evaluates all 41 species by Tier × RoleBucket marginal team value", () => {
    const report = runSpeciesBenchmark(config, { level: 25, rank: 5 });
    expect(report.level).toBe(25);
    expect(report.rank).toBe(5);
    expect(report.rows).toHaveLength(41);
    for (let i = 0; i < report.rows.length; i++) {
      const row = report.rows[i]!;
      expect(Number.isFinite(row.powerScore)).toBe(true);
      expect(row.powerScore).toBeGreaterThan(0);
      expect(["tank", "support", "melee", "ranged"]).toContain(row.roleBucket);
      expect(row.teamWinRate).toBeGreaterThanOrEqual(0);
      expect(row.teamWinRate).toBeLessThanOrEqual(1);
      expect(["偏强", "正常", "偏弱"]).toContain(row.verdict);
      if (i > 0) {
        expect(report.rows[i - 1]!.powerScore).toBeGreaterThanOrEqual(row.powerScore);
      }
    }
  }, 60000);

  it("Symmetric Arena mirror calibration achieves exact 50% bilateral win rate and balanced home/away sides", () => {
    const squad = PRESET_META_POOLS.normal.squads[0]!.members;
    const mirror = runSymmetricMatchup(config, squad, squad, {
      level: 25,
      rank: 5,
      seedCount: 5,
    });
    expect(mirror.totalGames).toBe(10);
    expect(mirror.aWinRate).toBe(0.5);
    expect(mirror.homeWins + mirror.awayWins).toBe(5);
    expect(mirror.aUnits).toHaveLength(5);
    expect(mirror.bUnits).toHaveLength(5);
  }, 30000);

  it("invuln frames dodge hits/CC and superArmor blocks stuns during assassin/bruiser ultimates", () => {
    const cfg = clone(config);
    cfg.Encounters[0]!.Enemies = [
      {
        Species: "medusa",
        Count: 1,
        Level: 25,
        Rank: 5,
        Health: 1,
        AttackScale: 1,
        DefenseScale: 1,
        Experience: 0,
        Souls: 1,
        Potions: 0,
        PotionsM: 0,
        PotionsL: 0,
      },
    ];
    const engine = TowerEngine.createPlaytest(cfg, {
      floor: 1,
      seed: 2463534242,
      party: ["dark_kid", "minotaur"],
      level: 25,
      rank: 5,
      hpPercent: 100,
      energy: 1000,
      startingGear: false,
      skillPolicy: "supported-only",
      autoPlay: false,
    });
    engine.dispatch({ type: "begin" });
    engine.dispatch({ type: "start" });
    // Advance until units close into ultimate range
    let dkCast = false;
    let minoCast = false;
    let sawInvuln = false;
    let sawSuperArmor = false;
    for (let step = 0; step < 30; step++) {
      engine.advance(10);
      if (!dkCast && engine.dispatch({ type: "ultimate", id: "dark_kid" }).ok) {
        dkCast = true;
        const mid = engine.getBattleSnapshot()!;
        if ((mid.units.find((u) => u.id === "dark_kid")?.invuln ?? 0) > 0) sawInvuln = true;
      }
      if (!minoCast && engine.dispatch({ type: "ultimate", id: "minotaur" }).ok) {
        minoCast = true;
      }
      const cur = engine.getBattleSnapshot()!;
      if (
        (cur.units.find((u) => u.id === "dark_kid")?.superArmor ?? 0) > 0 ||
        (cur.units.find((u) => u.id === "minotaur")?.superArmor ?? 0) > 0
      ) {
        sawSuperArmor = true;
      }
      if (dkCast && minoCast && sawInvuln && sawSuperArmor) break;
    }
    expect(dkCast).toBe(true);
    expect(minoCast).toBe(true);
    expect(sawInvuln).toBe(true);
    expect(sawSuperArmor).toBe(true);
  });

  it("runTierMetaMatrix computes symmetric round-robin win matrix", () => {
    const report = runTierMetaMatrix(config, "legendary", {
      level: 25,
      rank: 5,
      seedCount: 2,
    });
    expect(report.squads).toHaveLength(4);
    expect(report.matrix).toHaveLength(4);
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        expect(report.matrix[i]![j]!.winRate + report.matrix[j]![i]!.winRate).toBeCloseTo(1, 2);
      }
    }
  }, 60000);
});
