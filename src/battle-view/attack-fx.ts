import type { Snapshot } from "../core/engine";
import type { Unit } from "../core/model";

type TimedEvent = Snapshot["events"][number];

export interface SpellPalette {
  core: string;
  glow: string;
  trail: string;
  ring: string;
}

export interface AttackVisualOffset {
  dx: number;
  dy: number;
  lungeAmount: number;
  castingFlare: number;
  castDirX: number;
  palette: SpellPalette;
  slash: {
    progress: number;
    targetX: number;
    targetY: number;
    critical: boolean;
    color: string;
  } | null;
}

export interface VisualSpellBolt {
  actorId: string;
  targetId: string;
  kind: string;
  progress: number; // 0..1 flight, >1 impact fade
  age: number;
  isBeam: boolean;
  isHealOrBuff: boolean;
  critical: boolean;
  palette: SpellPalette;
}

const MELEE_STRIKE_WINDOW = 0.28;
const MELEE_PEAK_TIME = 0.085;
const RANGED_CAST_WINDOW = 0.24;
const SPELL_FLIGHT_DURATION = 0.2;
const SPELL_TOTAL_DURATION = 0.32;
const HIT_FLINCH_WINDOW = 0.14;

const MELEE_STRIKE_EVENTS = new Set([
  "hit",
  "dodge",
  "control",
  "petrify",
  "silence",
  "debuff",
  "stack",
]);

const RANGED_SPELL_EVENTS = new Set([
  "hit",
  "dodge",
  "heal",
  "ward",
  "buff",
  "debuff",
  "control",
  "petrify",
  "silence",
  "stack",
]);

export function isRangedUnit(u: Pick<Unit, "range" | "profile">): boolean {
  return u.range >= 3 || u.profile.Role === "ranged" || u.profile.Role === "healer";
}

export function spellPalette(kind: string, family?: string): SpellPalette {
  if (family === "holy" || kind === "princess") {
    return { core: "#fff9dc", glow: "#f7cf68", trail: "#f5c45299", ring: "#ffe69a" };
  }
  if (
    family === "fire" ||
    kind === "lava_spirit" ||
    kind === "nether_fire" ||
    kind === "flame_warrior" ||
    kind === "flame_skeleton" ||
    kind === "doomsday_satan"
  ) {
    return { core: "#fff3cc", glow: "#ff7a33", trail: "#ff5c1a99", ring: "#ffb36b" };
  }
  if (
    family === "poison" ||
    kind === "slime" ||
    kind === "green_snake" ||
    kind === "emerald_venom_drake" ||
    kind === "green_ooze" ||
    kind === "mushroom" ||
    kind === "man_eating_flower"
  ) {
    return { core: "#ecffc4", glow: "#7ee04b", trail: "#5ec43899", ring: "#b8f27c" };
  }
  if (
    family === "water" ||
    kind === "ice_ghost" ||
    kind === "spirit_turtle" ||
    kind === "sword_shield_frog"
  ) {
    return { core: "#ebfdff", glow: "#6bd6f2", trail: "#4bbfe099", ring: "#a8ecff" };
  }
  if (kind === "jellyfish" || kind === "thunder_beast" || kind === "storm_beast") {
    return { core: "#f2f8ff", glow: "#80b8ff", trail: "#9d7eff99", ring: "#c2dcff" };
  }
  if (
    kind === "medusa" ||
    kind === "skeleton_lich_king" ||
    kind === "eyeball" ||
    kind === "phantom_bat" ||
    kind === "dark_kid" ||
    kind === "nightmare_dragon" ||
    kind === "snake_demon"
  ) {
    return { core: "#fbe0ff", glow: "#cb72f5", trail: "#a34ce099", ring: "#e5a6ff" };
  }
  if (
    kind === "wind_bug" ||
    kind === "shaman_orc" ||
    kind === "treant" ||
    kind === "rock_beast" ||
    kind === "mudguard" ||
    kind === "pharaoh_beast" ||
    kind === "fluffy_jumper"
  ) {
    return { core: "#ecfff0", glow: "#72db9e", trail: "#e6b85c99", ring: "#b5f2c9" };
  }
  return { core: "#fff8e0", glow: "#f2ca6d", trail: "#e3b34f99", ring: "#ffe3a1" };
}

/**
 * Pure lunge curve: quick ease-out forward (0..MELEE_PEAK_TIME),
 * then smooth snap-back to 0 (MELEE_PEAK_TIME..MELEE_STRIKE_WINDOW).
 */
export function meleeLungeCurve(age: number): number {
  if (age < 0 || age > MELEE_STRIKE_WINDOW) return 0;
  if (age <= MELEE_PEAK_TIME) {
    const t = age / MELEE_PEAK_TIME;
    return 1 - (1 - t) * (1 - t) * (1 - t);
  }
  const t = (age - MELEE_PEAK_TIME) / (MELEE_STRIKE_WINDOW - MELEE_PEAK_TIME);
  return (1 - t) * (1 - t);
}

export function computeUnitAttackFx(
  u: Unit,
  units: readonly Unit[],
  events: readonly TimedEvent[],
  battleOrigin: number,
  battleNow: number,
  battleResult: string,
  unitSize: number,
  screenPos: (unit: Unit) => { x: number; y: number },
): AttackVisualOffset {
  const palette = spellPalette(u.kind);
  const defaultDir = u.enemy ? -1 : 1;
  const zero: AttackVisualOffset = {
    dx: 0,
    dy: 0,
    lungeAmount: 0,
    castingFlare: 0,
    castDirX: defaultDir,
    palette,
    slash: null,
  };
  if (u.hp <= 0 || u.entry > 0 || battleResult) return zero;

  const myPos = screenPos(u);
  const ranged = isRangedUnit(u);

  if (!ranged) {
    // Find latest melee strike event by this actor
    let bestEv: TimedEvent | null = null;
    let bestAge = Infinity;
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]!;
      const age = battleNow - (e.seconds - battleOrigin);
      if (age > MELEE_STRIKE_WINDOW) break;
      if (
        age >= 0 &&
        e.actor === u.id &&
        e.projectileId === 0 &&
        e.target !== u.id &&
        MELEE_STRIKE_EVENTS.has(e.kind)
      ) {
        if (age < bestAge) {
          bestAge = age;
          bestEv = e;
        }
      }
    }

    if (bestEv) {
      const curve = meleeLungeCurve(bestAge);
      const targetUnit = units.find((v) => v.id === bestEv!.target);
      const tPos = targetUnit ? screenPos(targetUnit) : { x: myPos.x + defaultDir * unitSize, y: myPos.y };
      const vx = tPos.x - myPos.x;
      const vy = tPos.y - myPos.y;
      const dist = Math.hypot(vx, vy) || 1;
      const nx = Math.abs(vx) + Math.abs(vy) > 1 ? vx / dist : defaultDir;
      const ny = Math.abs(vx) + Math.abs(vy) > 1 ? vy / dist : 0;
      const boost = bestEv.critical ? 1.18 : 1;
      const lungePx =
        Math.min(unitSize * 0.68, Math.max(unitSize * 0.36, dist * 0.44)) * boost;
      const dx = nx * lungePx * curve;
      const dy = ny * lungePx * 0.55 * curve - unitSize * 0.13 * curve;

      return {
        dx,
        dy,
        lungeAmount: curve,
        castingFlare: 0,
        castDirX: nx >= 0 ? 1 : -1,
        palette,
        slash:
          bestAge <= 0.16
            ? {
                progress: bestAge / 0.16,
                targetX: myPos.x + nx * Math.min(dist * 0.72, unitSize * 0.78),
                targetY: myPos.y + ny * Math.min(dist * 0.45, unitSize * 0.4) - unitSize * 0.46,
                critical: bestEv.critical,
                color: bestEv.critical ? "#ffe082" : palette.glow,
              }
            : null,
      };
    }

    // Subtle anticipation pull-back during melee windup
    if (u.action && (u.action.kind === "basic" || u.action.kind === "auto")) {
      const targetUnit = units.find((v) => v.id === u.action?.target);
      const dirX = targetUnit && Math.abs(targetUnit.x - u.x) > 1e-4
        ? targetUnit.x > u.x ? 1 : -1
        : defaultDir;
      return {
        ...zero,
        dx: -dirX * unitSize * 0.1,
        castDirX: dirX,
      };
    }
  } else {
    // Ranged unit cast recoil + casting hand flare on projectile launch or instant spell
    let bestEv: TimedEvent | null = null;
    let bestAge = Infinity;
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]!;
      const age = battleNow - (e.seconds - battleOrigin);
      if (age > RANGED_CAST_WINDOW) break;
      if (
        age >= 0 &&
        e.actor === u.id &&
        (e.kind === "launch" ||
          (e.projectileId === 0 && RANGED_SPELL_EVENTS.has(e.kind)))
      ) {
        if (age < bestAge) {
          bestAge = age;
          bestEv = e;
        }
      }
    }

    if (bestEv) {
      const t = bestAge / RANGED_CAST_WINDOW;
      const flare = 1 - t;
      const targetUnit = units.find((v) => v.id === bestEv!.target);
      const dirX =
        targetUnit && targetUnit.id !== u.id && Math.abs(targetUnit.x - u.x) > 1e-4
          ? targetUnit.x > u.x ? 1 : -1
          : defaultDir;
      return {
        dx: -dirX * unitSize * 0.1 * flare,
        dy: -unitSize * 0.08 * Math.sin(Math.PI * t),
        lungeAmount: 0,
        castingFlare: flare,
        castDirX: dirX,
        palette,
        slash: null,
      };
    }

    // Subtle charging glow while winding up ranged spell/ultimate
    if (u.action && u.action.kind !== "basic") {
      const targetUnit = units.find((v) => v.id === u.action?.target);
      const dirX =
        targetUnit && Math.abs(targetUnit.x - u.x) > 1e-4
          ? targetUnit.x > u.x ? 1 : -1
          : defaultDir;
      return {
        ...zero,
        castingFlare: 0.45,
        castDirX: dirX,
      };
    }
  }

  // Brief hit flinch when taking melee/ranged damage and not currently lunging
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    const age = battleNow - (e.seconds - battleOrigin);
    if (age > HIT_FLINCH_WINDOW) break;
    if (age >= 0 && e.target === u.id && e.kind === "hit" && e.actor !== u.id) {
      const attacker = units.find((v) => v.id === e.actor);
      const awayX = attacker && Math.abs(u.x - attacker.x) > 1e-4
        ? u.x >= attacker.x ? 1 : -1
        : -defaultDir;
      const flinch = (1 - age / HIT_FLINCH_WINDOW) * unitSize * 0.09;
      return { ...zero, dx: awayX * flinch };
    }
  }

  return zero;
}

/**
 * Synthesizes fast visual spell bolts/beams for ranged instant-delivery skills
 * (core projectiles in `b.projectiles` already render separately).
 */
export function collectRangedSpellBolts(
  units: readonly Unit[],
  events: readonly TimedEvent[],
  battleOrigin: number,
  battleNow: number,
  battleResult: string,
): VisualSpellBolt[] {
  if (battleResult) return [];
  const unitMap = new Map(units.map((u) => [u.id, u]));
  const bolts: VisualSpellBolt[] = [];
  const seen = new Set<string>();

  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    const age = battleNow - (e.seconds - battleOrigin);
    if (age > SPELL_TOTAL_DURATION) break;
    if (age < 0 || e.projectileId !== 0 || !e.actor || !e.target || e.actor === e.target) continue;
    if (!RANGED_SPELL_EVENTS.has(e.kind)) continue;

    const actor = unitMap.get(e.actor);
    const target = unitMap.get(e.target);
    if (!actor || !target || !isRangedUnit(actor)) continue;

    const bucket = Math.round(e.seconds * 20);
    const key = `${e.actor}|${e.target}|${bucket}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const isHealOrBuff = e.kind === "heal" || e.kind === "ward" || e.kind === "buff";
    const palette = isHealOrBuff
      ? { core: "#f2fff0", glow: "#8ce89d", trail: "#6fd49999", ring: "#c7ffd0" }
      : spellPalette(actor.kind);

    bolts.push({
      actorId: actor.id,
      targetId: target.id,
      kind: actor.kind,
      progress: age / SPELL_FLIGHT_DURATION,
      age,
      isBeam: actor.kind === "eyeball" && !isHealOrBuff,
      isHealOrBuff,
      critical: e.critical,
      palette,
    });
  }
  return bolts;
}
