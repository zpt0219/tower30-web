import { describe, expect, it } from "vitest";
import raw from "../../data/tower/trial.json";
import {
  collectRangedSpellBolts,
  computeUnitAttackFx,
  meleeLungeCurve,
} from "../../src/battle-view/attack-fx";
import { validateConfig } from "../../src/core/config";
import { TowerEngine } from "../../src/core/engine";

const config = validateConfig(raw, { allowUnknownEnemySpecies: false });

describe("Battle Attack Animation FX (melee lunge + ranged spell bolts)", () => {
  it("meleeLungeCurve peaks smoothly near 0.085s and snaps back to 0 by 0.28s", () => {
    expect(meleeLungeCurve(-0.01)).toBe(0);
    expect(meleeLungeCurve(0)).toBe(0);
    expect(meleeLungeCurve(0.085)).toBeCloseTo(1, 3);
    expect(meleeLungeCurve(0.18)).toBeGreaterThan(0.2);
    expect(meleeLungeCurve(0.18)).toBeLessThan(0.6);
    expect(meleeLungeCurve(0.28)).toBeCloseTo(0, 3);
    expect(meleeLungeCurve(0.35)).toBe(0);
  });

  it("produces forward lunge offset & slash for melee units on hit, and spell bolts/cast flare for ranged units", () => {
    const engine = TowerEngine.createPlaytest(config, {
      floor: 20,
      seed: 2463534242,
      party: ["hero", "princess", "lava_spirit", "eyeball"],
      level: 10,
      rank: 3,
      hpPercent: 100,
      energy: 0,
      startingGear: true,
      skillPolicy: "supported-only",
      autoPlay: true,
    });
    engine.dispatch({ type: "begin" });
    engine.dispatch({ type: "start" });

    let sawMeleeLunge = false;
    let sawMeleeSlash = false;
    let sawRangedCastFlare = false;
    let sawRangedSpellBolt = false;

    for (let t = 0; t < 420; t += 2) {
      engine.advance(2);
      const s = engine.getSnapshot();
      const b = s.battle;
      if (!b || b.result) break;
      const origin = s.seconds - b.seconds;
      const toScreen = (u: { x: number; z: number }) => ({
        x: ((u.x + 12.5) / 25) * 1000,
        y: 300 + (u.z / 12) * 300,
      });

      const hero = b.units.find((u) => u.id === "hero")!;
      const heroFx = computeUnitAttackFx(
        hero,
        b.units,
        s.events,
        origin,
        b.seconds,
        b.result,
        40,
        toScreen,
      );
      if (heroFx.lungeAmount > 0.3 && heroFx.dx > 5) sawMeleeLunge = true;
      if (heroFx.slash) sawMeleeSlash = true;

      for (const id of ["princess", "lava_spirit", "eyeball"]) {
        const caster = b.units.find((u) => u.id === id);
        if (!caster) continue;
        const fx = computeUnitAttackFx(
          caster,
          b.units,
          s.events,
          origin,
          b.seconds,
          b.result,
          40,
          toScreen,
        );
        if (fx.castingFlare > 0.5) sawRangedCastFlare = true;
      }

      const bolts = collectRangedSpellBolts(b.units, s.events, origin, b.seconds, b.result);
      if (bolts.length > 0) sawRangedSpellBolt = true;
    }

    expect(sawMeleeLunge).toBe(true);
    expect(sawMeleeSlash).toBe(true);
    expect(sawRangedCastFlare).toBe(true);
    expect(sawRangedSpellBolt).toBe(true);
  });
});
