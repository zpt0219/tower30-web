import { validateConfig, type Attributes, type Config } from "./config";
import { effectDefinitions, type EffectKey } from "./effects";
import { TowerEngine, isHuman } from "./engine";
import { clone } from "./math";
import { combatantAttributes } from "./projections";
import { applyStrategy, defaultStrategy } from "./strategy";

export const DEFAULT_AUDIT_SEEDS = [
  2463534242,
  123456,
  987654,
  135792468,
  20260401,
  314159265,
  777777777,
  1122334455,
  299792458,
  424242424,
];

export type Archetype =
  | "smart_princess"
  | "wasteful_princess"
  | "optimal_no_princess"
  | "early_no_princess"
  | "single_carry_princess";

export const ARCHETYPE_SPECS: readonly {
  id: Archetype;
  label: string;
  slug: string;
}[] = [
  { id: "smart_princess", label: "正常主力（带公主+集中养宠）", slug: "smart" },
  { id: "wasteful_princess", label: "乱配资源（均摊经验+不买装）", slug: "wasteful" },
  { id: "optimal_no_princess", label: "无公主极限（主角+4宠精调轮换）", slug: "no-princess" },
  { id: "early_no_princess", label: "无公主常规（仅前期7宠不轮换）", slug: "early-no-princess" },
  { id: "single_carry_princess", label: "单核偏科（全药水砸1只核心宠）", slug: "single-carry" },
];

export interface FloorMetric {
  floor: number;
  boss: boolean;
  title: string;
  result: "victory" | "loss" | "flee";
  seconds: number;
  endHpPct: number;
  deaths: number;
  reinforcements: number;
  rested: boolean;
  boughtGear: string[];
  boughtPotionUnits: number;
  goldAfter: number;
  heroLv: number;
  maxPetLv: number;
}

export interface RunSummary {
  archetype: Archetype;
  label: string;
  cleared: number;
  completed: boolean;
  allRank5: boolean;
  totalRests: number;
  totalDeaths: number;
  finalGold: number;
  floors: FloorMetric[];
}

export interface SingleSeedAudit {
  seed: number;
  runs: RunSummary[];
}

export interface ChapterAggregate {
  chapter: number;
  startFloor: number;
  endFloor: number;
  clearedSeeds: number;
  totalSeeds: number;
  avgHpPct: number;
  worstHpPct: number;
  worstFloor: number;
  avgDeaths: number;
  avgRests: number;
  avgEndGold: number;
}

export interface ToughFloorStat {
  floor: number;
  boss: boolean;
  title: string;
  attempts: number;
  fails: number;
  avgHpPct: number;
  minHpPct: number;
  deaths: number;
}

export interface ArchetypeAggregate {
  archetype: Archetype;
  label: string;
  seeds: number;
  passed: number;
  passRate: number;
  rank5Passed: number;
  clearedMin: number;
  clearedMedian: number;
  clearedMax: number;
  minWinHpMin: number;
  minWinHpMedian: number;
  avgWinHpMedian: number;
  deathsMedian: number;
  restsMedian: number;
  finalGoldMedian: number;
  failDistribution: { floor: number; count: number }[];
  chapters: ChapterAggregate[];
  toughFloors: ToughFloorStat[];
}

export function buildSeedList(count: number): number[] {
  const list = [...DEFAULT_AUDIT_SEEDS];
  let x = 0x9e3779b9;
  while (list.length < count) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    list.push((x >>> 0) || 1);
  }
  return list.slice(0, Math.max(1, count));
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1]! + sorted[mid]!) / 2
    : sorted[mid]!;
}

export function mean(values: number[]): number {
  return values.length ? values.reduce((s, x) => s + x, 0) / values.length : 0;
}

function memberScore(
  config: Config,
  m: ReturnType<TowerEngine["getSnapshot"]>["members"][number],
  lv: number,
) {
  const roleOf = (id: string) => config.Rules.Profiles[id]?.Role ?? "melee";
  const a = combatantAttributes(config, m.id, lv, [], m.rank);
  const rankScale = 1 + (m.rank - 1) * 0.2;
  const isHealer = roleOf(m.id) === "healer" || m.id === "shaman_orc";
  const tier = config.Rules.Species[m.id]?.Tier;
  const tVal = tier === "传说" ? 320 : tier === "精英" ? 130 : 0;
  return (
    (a.MaxHp * 0.12 + (a.Attack + a.Magic) * 2.4 + a.Defense * 0.9) *
      rankScale +
    tVal * (m.rank >= 5 ? 0.6 : m.rank >= 4 ? 0.3 : 0.02) +
    (isHealer && m.rank >= 3 ? 280 : 0) +
    m.rank * 320
  );
}

function gearScore(config: Config, mId: string, gId: string) {
  const g = config.Rules.Equipment.find((x) => x.Id === gId);
  if (!g) return -1;
  const a = g.Attributes;
  const effectVal =
    g.Effect === "overheal"
      ? 95
      : g.Effect === "emergency"
        ? 85
        : g.Effect === "spell_guard"
          ? 80
          : g.Effect === "arrival"
            ? 120
            : g.Effect === "attack_energy"
              ? 95
              : g.Effect === "hurt_energy"
                ? 90
                : 0;
  const postHealVal =
    mId === "princess" ? (g.PostBattleHealBonus ?? 0) * 400 : 0;
  const tierSuffix = gId.endsWith("_3") ? 200 : gId.endsWith("_2") ? 100 : 0;
  const atkW = mId === "princess" ? 0.2 : 2.2;
  const magW = mId === "princess" ? 2.4 : 0.2;
  const antiFireBook = mId === "princess" && g.Role === "ranged" ? -500 : 0;
  return (
    (a.MaxHp ?? 0) * 0.08 +
    (a.Attack ?? 0) * atkW +
    (a.Magic ?? 0) * magW +
    (a.Defense ?? 0) * 1.5 +
    effectVal +
    postHealVal +
    tierSuffix +
    antiFireBook
  );
}

function selectSmartCore(
  config: Config,
  monsters: ReturnType<TowerEngine["getSnapshot"]>["members"],
  floor: number,
  coreCount: number,
  maxTanks: number,
  allowExtraHealer: boolean,
) {
  const roleOf = (id: string) => config.Rules.Profiles[id]?.Role ?? "melee";
  const estLv = Math.max(4, Math.floor(floor * 0.35 + 4));
  const sorted = [...monsters].sort(
    (a, b) =>
      memberScore(config, b, Math.max(b.level, estLv)) -
      memberScore(config, a, Math.max(a.level, estLv)),
  );
  const core: typeof sorted = [];
  const tank =
    sorted.find(
      (m) => roleOf(m.id) === "tank" && m.rank >= (floor >= 30 ? 3 : 2),
    ) ?? sorted.find((m) => roleOf(m.id) === "tank");
  const rangedDps =
    sorted.find(
      (m) =>
        roleOf(m.id) === "ranged" &&
        m.id !== "shaman_orc" &&
        m.rank >= (floor >= 30 ? 3 : 2),
    ) ?? sorted.find((m) => roleOf(m.id) === "ranged");
  const healer =
    sorted.find(
      (m) =>
        (roleOf(m.id) === "healer" || m.id === "shaman_orc") &&
        m.rank >= (floor >= 30 ? 3 : 2),
    ) ??
    sorted.find((m) => roleOf(m.id) === "healer" || m.id === "shaman_orc");
  if (tank) core.push(tank);
  if (rangedDps && !core.includes(rangedDps)) core.push(rangedDps);
  if (healer && !core.includes(healer)) core.push(healer);
  for (const m of sorted) {
    if (core.length >= coreCount) break;
    const isHealerLike =
      roleOf(m.id) === "healer" ||
      m.id === "shaman_orc" ||
      m.id === "mushroom" ||
      m.id === "jellyfish";
    const extraHealer =
      !allowExtraHealer &&
      isHealerLike &&
      core.some(
        (c) =>
          roleOf(c.id) === "healer" ||
          c.id === "shaman_orc" ||
          c.id === "mushroom" ||
          c.id === "jellyfish",
      );
    const extraTank =
      roleOf(m.id) === "tank" &&
      core.filter((c) => roleOf(c.id) === "tank").length >= maxTanks;
    const tooManyMelee =
      roleOf(m.id) === "melee" &&
      core.filter((c) => roleOf(c.id) === "melee").length >= 3;
    if (
      !core.includes(m) &&
      !extraHealer &&
      !extraTank &&
      !tooManyMelee &&
      (m.rank >= (floor >= 30 ? 3 : 2) || floor < 10)
    ) {
      core.push(m);
    }
  }
  for (const m of sorted) {
    if (core.length >= coreCount) break;
    if (!core.includes(m)) core.push(m);
  }
  return core;
}

function buyAndEquip(
  config: Config,
  e: TowerEngine,
  humans: ("hero" | "princess")[],
  floor: number,
  buyPotions: boolean,
) {
  const boughtGear: string[] = [];
  for (const offer of [...config.Economy.Offers].sort(
    (a, b) => b.Stage - a.Stage || b.Price - a.Price,
  )) {
    const g = config.Rules.Equipment.find((x) => x.Id === offer.Item);
    if (!g || offer.Stage > e.getSnapshot().shopStage) continue;
    const snap = e.getSnapshot();
    const owned =
      snap.equipment.includes(offer.Item) ||
      snap.members.some((m) => Object.values(m.equipment).includes(offer.Item));
    if (owned) continue;
    const worthy = humans.some((hId) => {
      if (
        g.Wearer &&
        g.Wearer !== hId &&
        g.Wearer !== "human" &&
        g.Wearer !== "all"
      )
        return false;
      const cur = snap.members.find((x) => x.id === hId)!.equipment[g.Slot];
      return !cur || gearScore(config, hId, g.Id) > gearScore(config, hId, cur);
    });
    if (worthy && snap.gold >= offer.Price + snap.innPrice) {
      if (e.dispatch({ type: "buy", id: offer.Id, quantity: 1 }).ok) {
        boughtGear.push(g.Name);
      }
    }
  }
  for (const mId of humans) {
    const candidates = [...e.getSnapshot().equipment].sort(
      (a, b) => gearScore(config, mId, b) - gearScore(config, mId, a),
    );
    for (const gId of candidates) {
      const g = config.Rules.Equipment.find((x) => x.Id === gId);
      if (!g) continue;
      const cur = e.getSnapshot().members.find((x) => x.id === mId)!.equipment[
        g.Slot
      ];
      if (!cur || gearScore(config, mId, gId) > gearScore(config, mId, cur)) {
        e.dispatch({ type: "equip", id: mId, gear: gId });
      }
    }
  }
  let boughtPotionUnits = 0;
  if (buyPotions && floor >= 10) {
    for (const [pid, units] of [
      ["potion_l", 20],
      ["potion_m", 4],
      ["potion_0", 1],
    ] as const) {
      while (e.getSnapshot().gold >= 260) {
        if (!e.dispatch({ type: "buy", id: pid, quantity: 1 }).ok) break;
        boughtPotionUnits += units;
      }
    }
  }
  return { boughtGear, boughtPotionUnits };
}

export function runArchetype(
  config: Config,
  archetype: Archetype,
  label: string,
  runSeed: number,
  options?: {
    stopAfterFloor?: number;
    onPreBattle?: (floor: number, engine: TowerEngine) => void;
    onPreFinish?: (floor: number, engine: TowerEngine) => void;
    onFloorDone?: (floor: number, result: "victory" | "loss" | "flee") => void;
  },
): RunSummary {
  const roleOf = (id: string) => config.Rules.Profiles[id]?.Role ?? "melee";
  const e = new TowerEngine(config, runSeed);
  const floors: FloorMetric[] = [];
  let totalRests = 0;
  let totalDeaths = 0;
  const maxFloor = Math.min(config.Floors.length, options?.stopAfterFloor ?? config.Floors.length);

  for (let f = 1; f <= maxFloor; f++) {
    const enc = config.Encounters.find((x) => x.Id === config.Floors[f - 1]!.Encounter)!;
    if (archetype !== "wasteful_princess") {
      for (const m of e.getSnapshot().members) {
        if (!isHuman(m.id)) {
          while (e.dispatch({ type: "rank", id: m.id }).ok) {}
        }
      }
    }

    const monsters = [...e.getSnapshot().members].filter((m) => !isHuman(m.id));
    let activeSet = new Set<string>(monsters.map((m) => m.id));
    let topSet = new Set<string>();
    let boughtGear: string[] = [];
    let boughtPotionUnits = 0;
    let rested = false;

    if (archetype === "smart_princess") {
      const coreCount = f < 15 ? 4 : f < 40 ? 5 : f < 82 ? 6 : f < 95 ? 7 : 8;
      const core = selectSmartCore(config, monsters, f, coreCount, 1, false);
      activeSet = new Set(core.map((m) => m.id));
      topSet = new Set(core.slice(0, 5).map((m) => m.id));
      for (const m of monsters) {
        if (!activeSet.has(m.id) && m.level > 1) e.dispatch({ type: "refund", id: m.id });
      }
      ({ boughtGear, boughtPotionUnits } = buyAndEquip(config, e, ["hero", "princess"], f, true));
      let trained = true;
      while (trained) {
        trained = false;
        const candidates = e
          .getSnapshot()
          .members.filter((m) => !isHuman(m.id) && activeSet.has(m.id))
          .sort(
            (a, b) =>
              a.level + (topSet.has(a.id) ? 0 : 4) - (b.level + (topSet.has(b.id) ? 0 : 4)),
          );
        for (const c of candidates) {
          if (e.dispatch({ type: "train", id: c.id }).ok) {
            trained = true;
            break;
          }
        }
      }
      if (
        e.getSnapshot().members.some(
          (m) =>
            (isHuman(m.id) || activeSet.has(m.id)) &&
            (m.hp <= 0 || m.hp < m.attributes.MaxHp * (f % 5 === 0 ? 0.92 : 0.72)),
        )
      ) {
        rested = e.dispatch({ type: "rest" }).ok;
      }
    } else if (archetype === "optimal_no_princess") {
      const coreCount = f < 15 ? 4 : f < 40 ? 5 : f < 75 ? 7 : 9;
      const core = selectSmartCore(config, monsters, f, coreCount, 2, true);
      activeSet = new Set(core.map((m) => m.id));
      topSet = new Set(core.slice(0, 5).map((m) => m.id));
      for (const m of monsters) {
        if (!activeSet.has(m.id) && m.level > 1) e.dispatch({ type: "refund", id: m.id });
      }
      ({ boughtGear, boughtPotionUnits } = buyAndEquip(config, e, ["hero"], f, true));
      let trained = true;
      while (trained) {
        trained = false;
        const candidates = e
          .getSnapshot()
          .members.filter((m) => !isHuman(m.id) && activeSet.has(m.id))
          .sort(
            (a, b) =>
              a.level + (topSet.has(a.id) ? 0 : 4) - (b.level + (topSet.has(b.id) ? 0 : 4)),
          );
        for (const c of candidates) {
          if (e.dispatch({ type: "train", id: c.id }).ok) {
            trained = true;
            break;
          }
        }
      }
      if (
        e.getSnapshot().members.some(
          (m) =>
            (m.id === "hero" || activeSet.has(m.id)) &&
            (m.hp <= 0 || m.hp < m.attributes.MaxHp * (f % 5 === 0 ? 0.92 : 0.72)),
        )
      ) {
        rested = e.dispatch({ type: "rest" }).ok;
      }
    } else if (archetype === "early_no_princess") {
      const pool = new Set(monsters.slice(0, 7).map((m) => m.id));
      activeSet = pool;
      for (const m of monsters) {
        if (!pool.has(m.id) && m.level > 1) e.dispatch({ type: "refund", id: m.id });
      }
      let trained = true;
      while (trained) {
        trained = false;
        for (const c of e
          .getSnapshot()
          .members.filter((m) => !isHuman(m.id) && pool.has(m.id))
          .sort((a, b) => a.level - b.level)) {
          if (e.dispatch({ type: "train", id: c.id }).ok) {
            trained = true;
            break;
          }
        }
      }
      if (
        e.getSnapshot().members.some(
          (m) =>
            (m.id === "hero" || pool.has(m.id)) &&
            (m.hp <= 0 || m.hp < m.attributes.MaxHp * 0.72),
        )
      ) {
        rested = e.dispatch({ type: "rest" }).ok;
      }
    } else if (archetype === "single_carry_princess") {
      ({ boughtGear, boughtPotionUnits } = buyAndEquip(config, e, ["hero", "princess"], f, true));
      const carry =
        [...monsters].sort((a, b) => memberScore(config, b, 25) - memberScore(config, a, 25))[0];
      if (carry) {
        activeSet = new Set([carry.id, ...monsters.slice(0, 2).map((m) => m.id)]);
        for (const m of monsters) {
          if (m.id !== carry.id && m.level > 1) e.dispatch({ type: "refund", id: m.id });
        }
        while (e.dispatch({ type: "train", id: carry.id }).ok) {}
      }
      if (
        e.getSnapshot().members.some(
          (m) =>
            (isHuman(m.id) || activeSet.has(m.id)) &&
            (m.hp <= 0 || m.hp < m.attributes.MaxHp * 0.75),
        )
      ) {
        rested = e.dispatch({ type: "rest" }).ok;
      }
    } else {
      let trained = true;
      while (trained) {
        trained = false;
        for (const c of e
          .getSnapshot()
          .members.filter((m) => !isHuman(m.id))
          .sort((a, b) => a.level - b.level)) {
          if (e.dispatch({ type: "train", id: c.id }).ok) {
            trained = true;
            break;
          }
        }
      }
      if (e.getSnapshot().members.some((m) => m.hp <= 0)) {
        rested = e.dispatch({ type: "rest" }).ok;
      }
    }
    if (rested) totalRests++;

    options?.onPreBattle?.(f, e);

    const includePrincess =
      archetype === "smart_princess" ||
      archetype === "wasteful_princess" ||
      archetype === "single_carry_princess";
    const aliveMonsters = e
      .getSnapshot()
      .members.filter((m) => !isHuman(m.id) && m.hp > 0)
      .sort((a, b) =>
        archetype === "early_no_princess"
          ? a.id.localeCompare(b.id)
          : memberScore(config, b, b.level) - memberScore(config, a, a.level),
      );

    const openingMonsters: string[] = [];
    const needPets = includePrincess ? 3 : 4;
    if (archetype === "smart_princess" || archetype === "optimal_no_princess") {
      const tank = aliveMonsters.find((m) => roleOf(m.id) === "tank");
      if (tank) openingMonsters.push(tank.id);
      for (const m of aliveMonsters) {
        if (openingMonsters.length >= needPets) break;
        if (
          !openingMonsters.includes(m.id) &&
          roleOf(m.id) !== "healer" &&
          m.id !== "shaman_orc" &&
          m.id !== "mushroom" &&
          m.id !== "jellyfish"
        ) {
          openingMonsters.push(m.id);
        }
      }
    }
    for (const m of aliveMonsters) {
      if (openingMonsters.length >= needPets) break;
      if (!openingMonsters.includes(m.id)) openingMonsters.push(m.id);
    }

    const wanted = [
      "hero",
      ...(includePrincess ? ["princess"] : []),
      ...openingMonsters,
    ];
    e.dispatch({ type: "begin" });
    for (const id of e.getBattleSnapshot()!.opening) {
      if (id !== "hero" && !wanted.includes(id)) e.dispatch({ type: "opening", id });
    }
    for (const id of wanted) {
      if (id !== "hero" && !e.getBattleSnapshot()!.opening.includes(id)) {
        e.dispatch({ type: "opening", id });
      }
    }
    e.dispatch({ type: "start" });

    const strat = {
      ...defaultStrategy(),
      reinforcementOrder: aliveMonsters.map((m) => m.id),
      ultimateOrder: [
        ...(includePrincess ? ["princess"] : []),
        "hero",
        ...aliveMonsters.map((m) => m.id),
      ],
    };

    for (let t = 0; t < 18000 && !e.getBattleSnapshot()!.result; t += 6) {
      if (archetype === "wasteful_princess") {
        const b = e.getBattleSnapshot()!;
        for (const u of b.units) {
          if (!u.enemy && u.hp > 0 && u.energy >= 1000) {
            e.dispatch({ type: "ultimate", id: u.id });
          }
        }
        if (
          b.tickets > 0 &&
          b.units.filter((u) => !u.enemy && u.hp > 0).length < 5
        ) {
          const next = e
            .getSnapshot()
            .members.filter((m) => m.hp > 0 && !b.units.some((u) => u.id === m.id))[0];
          if (next) e.dispatch({ type: "reinforce", id: next.id });
        }
      } else {
        applyStrategy(e, strat);
      }
      e.advance(6);
    }

    const b = e.getBattleSnapshot()!;
    const allies = b.units.filter((u) => !u.enemy);
    const maxHpSum = allies.reduce((s, u) => s + u.attributes.MaxHp, 0) || 1;
    const hpSum = allies.reduce((s, u) => s + Math.max(0, u.hp), 0);
    const endHpPct = (hpSum / maxHpSum) * 100;
    const deaths = allies.filter((u) => u.hp <= 0).length;
    const reinforcements = Math.max(0, allies.length - b.opening.length);
    totalDeaths += deaths;

    const result = (b.result || "flee") as "victory" | "loss" | "flee";
    options?.onFloorDone?.(f, result);
    if (result !== "victory") {
      const snapFail = e.getSnapshot();
      floors.push({
        floor: f,
        boss: enc.Boss,
        title: enc.Title,
        result,
        seconds: Number(b.seconds.toFixed(1)),
        endHpPct: Number(endHpPct.toFixed(1)),
        deaths,
        reinforcements,
        rested,
        boughtGear,
        boughtPotionUnits,
        goldAfter: snapFail.gold,
        heroLv: snapFail.members.find((m) => m.id === "hero")!.level,
        maxPetLv: Math.max(
          0,
          ...snapFail.members.filter((m) => !isHuman(m.id)).map((m) => m.level),
        ),
      });
      return {
        archetype,
        label,
        cleared: f - 1,
        completed: false,
        allRank5: false,
        totalRests,
        totalDeaths,
        finalGold: snapFail.gold,
        floors,
      };
    }

    options?.onPreFinish?.(f, e);
    e.dispatch({ type: "finish" });
    const after = e.getSnapshot();
    floors.push({
      floor: f,
      boss: enc.Boss,
      title: enc.Title,
      result,
      seconds: Number(b.seconds.toFixed(1)),
      endHpPct: Number(endHpPct.toFixed(1)),
      deaths,
      reinforcements,
      rested,
      boughtGear,
      boughtPotionUnits,
      goldAfter: after.gold,
      heroLv: after.members.find((m) => m.id === "hero")!.level,
      maxPetLv: Math.max(
        0,
        ...after.members.filter((m) => !isHuman(m.id)).map((m) => m.level),
      ),
    });
  }

  for (const m of e.getSnapshot().members) {
    if (!isHuman(m.id)) while (e.dispatch({ type: "rank", id: m.id }).ok) {}
  }
  const fin = e.getSnapshot();
  return {
    archetype,
    label,
    cleared: floors.filter((x) => x.result === "victory").length,
    completed: fin.completed,
    allRank5: fin.members.filter((m) => !isHuman(m.id)).every((m) => m.rank === 5),
    totalRests,
    totalDeaths,
    finalGold: fin.gold,
    floors,
  };
}

export function summarizeMultiSeed(
  results: SingleSeedAudit[],
  archetypes?: Archetype[],
): ArchetypeAggregate[] {
  const specs = archetypes
    ? ARCHETYPE_SPECS.filter((s) => archetypes.includes(s.id))
    : ARCHETYPE_SPECS;
  return specs.map((spec) => {
    const list = results
      .map((r) => r.runs.find((x) => x.archetype === spec.id))
      .filter((x): x is RunSummary => !!x);
    const passed = list.filter((r) => r.completed);
    const clearedList = list.map((r) => r.cleared);
    const failMap = new Map<number, number>();
    for (const r of list) {
      if (!r.completed) {
        const failFloor = r.floors[r.floors.length - 1]?.floor ?? r.cleared + 1;
        failMap.set(failFloor, (failMap.get(failFloor) ?? 0) + 1);
      }
    }
    const failDistribution = [...failMap.entries()]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .map(([floor, count]) => ({ floor, count }));
    const minWinHps = list.map((r) => {
      const wins = r.floors.filter((f) => f.result === "victory");
      return wins.length ? Math.min(...wins.map((f) => f.endHpPct)) : 0;
    });
    const avgWinHps = list.map((r) =>
      mean(r.floors.filter((f) => f.result === "victory").map((f) => f.endHpPct)),
    );
    const chapters: ChapterAggregate[] = [];
    for (let ch = 0; ch < 5; ch++) {
      const startFloor = ch * 20 + 1;
      const endFloor = (ch + 1) * 20;
      const chWins = list.flatMap((r) =>
        r.floors.filter(
          (f) => f.floor >= startFloor && f.floor <= endFloor && f.result === "victory",
        ),
      );
      const chAll = list.flatMap((r) =>
        r.floors.filter((f) => f.floor >= startFloor && f.floor <= endFloor),
      );
      const clearedSeeds = list.filter(
        (r) =>
          r.floors.filter(
            (f) => f.floor >= startFloor && f.floor <= endFloor && f.result === "victory",
          ).length === 20,
      ).length;
      const worst = chWins.reduce<FloorMetric | null>(
        (best, x) => (!best || x.endHpPct < best.endHpPct ? x : best),
        null,
      );
      const endGolds = list
        .map((r) => r.floors.find((f) => f.floor === endFloor)?.goldAfter)
        .filter((x): x is number => typeof x === "number");
      chapters.push({
        chapter: ch + 1,
        startFloor,
        endFloor,
        clearedSeeds,
        totalSeeds: list.length,
        avgHpPct: Number(mean(chWins.map((f) => f.endHpPct)).toFixed(1)),
        worstHpPct: worst ? worst.endHpPct : 0,
        worstFloor: worst ? worst.floor : 0,
        avgDeaths: Number(
          (list.length ? chAll.reduce((s, f) => s + f.deaths, 0) / list.length : 0).toFixed(1),
        ),
        avgRests: Number(
          (list.length ? chAll.filter((f) => f.rested).length / list.length : 0).toFixed(1),
        ),
        avgEndGold: Math.round(mean(endGolds)),
      });
    }
    const byFloor = new Map<
      number,
      { boss: boolean; title: string; attempts: number; fails: number; hps: number[]; deaths: number }
    >();
    for (const r of list) {
      for (const f of r.floors) {
        const entry = byFloor.get(f.floor) ?? {
          boss: f.boss,
          title: f.title,
          attempts: 0,
          fails: 0,
          hps: [],
          deaths: 0,
        };
        entry.attempts++;
        if (f.result !== "victory") entry.fails++;
        else entry.hps.push(f.endHpPct);
        entry.deaths += f.deaths;
        byFloor.set(f.floor, entry);
      }
    }
    const toughFloors: ToughFloorStat[] = [...byFloor.entries()]
      .sort((a, b) => {
        if (b[1].fails !== a[1].fails) return b[1].fails - a[1].fails;
        return mean(a[1].hps) - mean(b[1].hps);
      })
      .slice(0, 12)
      .map(([floor, st]) => ({
        floor,
        boss: st.boss,
        title: st.title,
        attempts: st.attempts,
        fails: st.fails,
        avgHpPct: st.hps.length ? Number(mean(st.hps).toFixed(1)) : 0,
        minHpPct: st.hps.length ? Number(Math.min(...st.hps).toFixed(1)) : 0,
        deaths: st.deaths,
      }));
    return {
      archetype: spec.id,
      label: spec.label,
      seeds: list.length,
      passed: passed.length,
      passRate: list.length ? passed.length / list.length : 0,
      rank5Passed: passed.filter((r) => r.allRank5).length,
      clearedMin: clearedList.length ? Math.min(...clearedList) : 0,
      clearedMedian: Math.round(median(clearedList)),
      clearedMax: clearedList.length ? Math.max(...clearedList) : 0,
      minWinHpMin: Number((minWinHps.length ? Math.min(...minWinHps) : 0).toFixed(1)),
      minWinHpMedian: Number(median(minWinHps).toFixed(1)),
      avgWinHpMedian: Number(median(avgWinHps).toFixed(1)),
      deathsMedian: Math.round(median(list.map((r) => r.totalDeaths))),
      restsMedian: Math.round(median(list.map((r) => r.totalRests))),
      finalGoldMedian: Math.round(median(list.map((r) => r.finalGold))),
      failDistribution,
      chapters,
      toughFloors,
    };
  });
}

// ============================================================
// Item D: 41-Species Power Benchmark (Same Level / Same Rank)
// ============================================================

export interface SpeciesBenchmarkRow {
  id: string;
  name: string;
  tier: string;
  role: string;
  level: number;
  rank: number;
  maxHp: number;
  attack: number;
  magic: number;
  defense: number;
  resistance: number;
  duelWins: number;
  duelTotal: number;
  duelWinRate: number;
  duelDps: number;
  duelHps: number;
  teamDamage: number;
  teamHealing: number;
  teamAbsorbed: number;
  teamDps: number;
  teamHps: number;
  teamShieldPs: number;
  teamControls: number;
  teamWin: boolean;
  teamSurvived: boolean;
  powerScore: number;
  tierMedianScore: number;
  tierRatio: number;
  verdict: "偏强" | "正常" | "偏弱";
}

export interface SpeciesBenchmarkReport {
  level: number;
  rank: number;
  seed: number;
  configHash: string;
  duelOpponents: string[];
  rows: SpeciesBenchmarkRow[];
}

export function runSpeciesBenchmark(
  rawConfig: Config,
  options?: {
    level?: number;
    rank?: number;
    seed?: number;
    onProgress?: (done: number, total: number, speciesId: string) => void;
  },
): SpeciesBenchmarkReport {
  const config = validateConfig(rawConfig, { allowUnknownEnemySpecies: true });
  const level = options?.level ?? 25;
  const rank = options?.rank ?? 5;
  const seed = options?.seed ?? 2463534242;
  const configHash = new TowerEngine(config, seed).configHash;

  // Choose 4 standardized role-balanced Elite duel opponents present in config
  const preferredOpponents = [
    "thunder_beast", // tank
    "flame_skeleton", // melee
    "lava_spirit", // ranged DPS
    "shaman_orc", // ranged healer/support
  ];
  const validSpecies = new Set(config.Species.map((s) => s.Id));
  const duelOpponents = preferredOpponents.filter((id) => validSpecies.has(id));
  if (duelOpponents.length < 4) {
    for (const s of config.Species) {
      if (duelOpponents.length >= 4) break;
      if (!duelOpponents.includes(s.Id)) duelOpponents.push(s.Id);
    }
  }

  // Standardized 5v5 team benchmark enemy squad (4 balanced roles at matching Lv/Rank)
  const teamFloor = Math.min(config.Floors.length, Math.max(1, Math.round(level * 2.5)));
  const tempRows: Omit<SpeciesBenchmarkRow, "tierMedianScore" | "tierRatio" | "verdict">[] = [];
  const total = config.Species.length;

  for (let idx = 0; idx < total; idx++) {
    const sp = config.Species[idx]!;
    const id = sp.Id;
    const spRule = config.Rules.Species[id]!;
    const profile = config.Rules.Profiles[id]!;
    const attrs = combatantAttributes(config, id, level, [], rank);

    let duelWins = 0;
    let duelDamage = 0;
    let duelHealing = 0;
    let duelSeconds = 0;

    for (let oIdx = 0; oIdx < duelOpponents.length; oIdx++) {
      const oppId = duelOpponents[oIdx]!;
      const duelCfg = clone(config);
      const enc = duelCfg.Encounters.find((e) => e.Id === duelCfg.Floors[0]!.Encounter)!;
      enc.Enemies = [
        {
          Species: oppId,
          Count: 1,
          Level: level,
          Rank: rank,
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
      const engine = TowerEngine.createPlaytest(duelCfg, {
        floor: 1,
        seed: seed + oIdx * 97,
        party: [id],
        level,
        rank,
        hpPercent: 100,
        energy: 0,
        startingGear: false,
        skillPolicy: "supported-only",
        autoPlay: true,
        strategy: { ...defaultStrategy(), ultimateOrder: [id], reinforcementOrder: [] },
      });
      engine.dispatch({ type: "begin" });
      engine.dispatch({ type: "start" });
      const strat = engine.getPlaytestSetup()!.strategy!;
      for (let t = 0; t < 4800 && !engine.getBattleSnapshot()!.result; t += 6) {
        applyStrategy(engine, strat);
        engine.advance(6);
      }
      const b = engine.getBattleSnapshot()!;
      const selfUnit = b.units.find((u) => !u.enemy && u.id === id);
      if (b.result === "victory") duelWins++;
      duelDamage += selfUnit?.damage ?? 0;
      duelHealing += selfUnit?.healing ?? 0;
      duelSeconds += Math.max(1, b.seconds);
    }

    // 5v5 standardized team benchmark (without princess stealing heals so healers/tanks show true value)
    const teamCfg = clone(config);
    const encTeam = teamCfg.Encounters.find((e) => e.Id === teamCfg.Floors[teamFloor - 1]!.Encounter)!;
    encTeam.Enemies = duelOpponents.map((oppId) => ({
      Species: oppId,
      Count: 1,
      Level: level,
      Rank: rank,
      Health: 1.8,
      AttackScale: 1.0,
      DefenseScale: 1.05,
      Experience: 0,
      Souls: 1,
      Potions: 0,
      PotionsM: 0,
      PotionsL: 0,
    }));
    const supportPool = ["sword_shield_orc", "emerald_venom_drake", "thunder_beast", "flame_skeleton", "lava_spirit"].filter(
      (x) => validSpecies.has(x) && x !== id,
    );
    const party = ["hero", id, ...supportPool.slice(0, 3)];
    const teamEngine = TowerEngine.createPlaytest(teamCfg, {
      floor: teamFloor,
      seed: seed + 503,
      party,
      level,
      rank,
      hpPercent: 85,
      energy: 0,
      startingGear: true,
      skillPolicy: "supported-only",
      autoPlay: true,
      strategy: {
        ...defaultStrategy(),
        ultimateOrder: [id, "hero", ...supportPool.slice(0, 3)],
        reinforcementOrder: [],
      },
    });
    teamEngine.dispatch({ type: "begin" });
    teamEngine.dispatch({ type: "start" });
    const seenEventIds = new Set<number>();
    let teamControls = 0;
    const teamStrat = teamEngine.getPlaytestSetup()!.strategy!;
    for (let t = 0; t < 5400 && !teamEngine.getBattleSnapshot()!.result; t += 6) {
      applyStrategy(teamEngine, teamStrat);
      teamEngine.advance(6);
      for (const ev of teamEngine.getSnapshot().events) {
        if (seenEventIds.has(ev.id)) continue;
        seenEventIds.add(ev.id);
        if (ev.actor === id && (ev.kind === "control" || ev.kind === "cancel")) {
          teamControls++;
        }
      }
    }
    const tb = teamEngine.getBattleSnapshot()!;
    const unit = tb.units.find((u) => !u.enemy && u.id === id);
    const sec = Math.max(1, tb.seconds);
    const teamDamage = unit?.damage ?? 0;
    const teamHealing = unit?.healing ?? 0;
    const teamAbsorbed = unit?.absorbed ?? 0;
    const teamDps = teamDamage / sec;
    const teamHps = teamHealing / sec;
    const teamShieldPs = teamAbsorbed / sec;
    const teamTankPs = (unit?.hurtEnergy ?? 0) / sec;
    const teamSurvived = (unit?.hp ?? 0) > 0;
    const duelWinRate = duelOpponents.length ? duelWins / duelOpponents.length : 0;
    const duelDps = duelDamage / Math.max(1, duelSeconds);
    const duelHps = duelHealing / Math.max(1, duelSeconds);

    // Transparent composite power score combining 1v1 viability + 5v5 DPS/heal/shield/tank/CC
    const powerScore = Number(
      (
        duelWinRate * 40 +
        (teamDps + duelDps * 0.5) * 0.14 +
        (teamHps + duelHps * 0.5) * 0.16 +
        teamShieldPs * 0.18 +
        teamTankPs * 0.45 +
        teamControls * 4.0 +
        (tb.result === "victory" ? 8 : 0) +
        (teamSurvived ? 8 : 0)
      ).toFixed(1),
    );

    tempRows.push({
      id,
      name: sp.Name,
      tier: spRule.Tier,
      role: profile.Role,
      level,
      rank,
      maxHp: attrs.MaxHp,
      attack: attrs.Attack,
      magic: attrs.Magic,
      defense: attrs.Defense,
      resistance: attrs.Resistance,
      duelWins,
      duelTotal: duelOpponents.length,
      duelWinRate: Number(duelWinRate.toFixed(2)),
      duelDps: Number(duelDps.toFixed(1)),
      duelHps: Number(duelHps.toFixed(1)),
      teamDamage: Math.round(teamDamage),
      teamHealing: Math.round(teamHealing),
      teamAbsorbed: Math.round(teamAbsorbed),
      teamDps: Number(teamDps.toFixed(1)),
      teamHps: Number(teamHps.toFixed(1)),
      teamShieldPs: Number(teamShieldPs.toFixed(1)),
      teamControls,
      teamWin: tb.result === "victory",
      teamSurvived,
      powerScore,
    });
    options?.onProgress?.(idx + 1, total, id);
  }

  // Group by Tier to detect over/under-tuned outliers relative to tier peers
  const tierMedians = new Map<string, number>();
  for (const tier of new Set(tempRows.map((r) => r.tier))) {
    const scores = tempRows.filter((r) => r.tier === tier).map((r) => r.powerScore);
    tierMedians.set(tier, Math.max(1, median(scores)));
  }

  const rows: SpeciesBenchmarkRow[] = tempRows
    .map((r) => {
      const tierMedianScore = Number((tierMedians.get(r.tier) ?? 1).toFixed(1));
      const tierRatio = Number((r.powerScore / tierMedianScore).toFixed(2));
      const verdict: SpeciesBenchmarkRow["verdict"] =
        tierRatio >= 1.28 ? "偏强" : tierRatio <= 0.72 ? "偏弱" : "正常";
      return {
        ...r,
        tierMedianScore,
        tierRatio,
        verdict,
      };
    })
    .sort((a, b) => b.powerScore - a.powerScore);

  return {
    level,
    rank,
    seed,
    configHash,
    duelOpponents,
    rows,
  };
}

// ============================================================
// Item C & E: 100-Floor Overview, Economy & Soul Integrity
// ============================================================

export interface FloorOverviewRow {
  floor: number;
  chapter: number;
  boss: boolean;
  encounterId: string;
  title: string;
  theme: string;
  enemyUnits: number;
  enemySummary: string;
  maxLevel: number;
  maxRank: number;
  avgHealth: number;
  avgAttackScale: number;
  avgDefenseScale: number;
  gold: number;
  humanXp: number;
  potionUnits: number;
  gearDrops: string[];
}

export interface ChapterEconomyRow {
  chapter: number;
  startFloor: number;
  endFloor: number;
  bosses: number;
  gold: number;
  humanXp: number;
  potionUnits: number;
  avgHealth: number;
  avgAttackScale: number;
  avgDefenseScale: number;
}

export interface SoulAuditRow {
  speciesId: string;
  name: string;
  tier: string;
  totalSouls: number;
  appearances: number;
  firstFloor: number;
  lastFloor: number;
  status: "ok" | "missing" | "excess";
}

export interface TrialIntegrityReport {
  floorCount: number;
  bossCount: number;
  speciesCount: number;
  speciesWith25Souls: number;
  totalGold: number;
  totalHumanXp: number;
  totalPotionUnits: number;
  totalPotionXp: number;
  totalShopGearCost: number;
  totalShopPotionCost: number;
  bossGearDrops: number;
  floors: FloorOverviewRow[];
  chapters: ChapterEconomyRow[];
  souls: SoulAuditRow[];
  soulAnomalies: SoulAuditRow[];
  issues: string[];
}

export function inspectTrialEconomy(config: Config): TrialIntegrityReport {
  const speciesNames = new Map(config.Species.map((s) => [s.Id, s.Name]));
  const soulMap = new Map<
    string,
    { total: number; appearances: number; firstFloor: number; lastFloor: number }
  >();
  for (const s of config.Species) {
    soulMap.set(s.Id, { total: 0, appearances: 0, firstFloor: 0, lastFloor: 0 });
  }

  const floors: FloorOverviewRow[] = [];
  let totalGold = 0;
  let totalHumanXp = 0;
  let totalPotionUnits = 0;
  let bossGearDrops = 0;

  for (const f of config.Floors) {
    const enc = config.Encounters.find((e) => e.Id === f.Encounter);
    if (!enc) continue;
    const chapter = Math.min(5, Math.floor((f.Number - 1) / 20) + 1);
    const enemyUnits = enc.Enemies.reduce((s, e) => s + e.Count, 0);
    const maxLevel = Math.max(0, ...enc.Enemies.map((e) => e.Level));
    const maxRank = Math.max(0, ...enc.Enemies.map((e) => e.Rank));
    const avgHealth = Number(mean(enc.Enemies.map((e) => e.Health)).toFixed(2));
    const avgAttackScale = Number(mean(enc.Enemies.map((e) => e.AttackScale)).toFixed(2));
    const avgDefenseScale = Number(mean(enc.Enemies.map((e) => e.DefenseScale)).toFixed(2));
    const humanXp = enc.Enemies.reduce((s, e) => s + e.Experience * e.Count, 0);
    const potionUnits = enc.Enemies.reduce(
      (s, e) => s + (e.Potions + e.PotionsM * 4 + e.PotionsL * 20) * e.Count,
      0,
    );
    for (const g of enc.Enemies) {
      const entry = soulMap.get(g.Species);
      if (entry) {
        entry.total += g.Count * g.Souls;
        entry.appearances += 1;
        if (!entry.firstFloor || f.Number < entry.firstFloor) entry.firstFloor = f.Number;
        if (f.Number > entry.lastFloor) entry.lastFloor = f.Number;
      }
    }
    totalGold += enc.Gold;
    totalHumanXp += humanXp;
    totalPotionUnits += potionUnits;
    bossGearDrops += f.Equipment.length;

    floors.push({
      floor: f.Number,
      chapter,
      boss: enc.Boss,
      encounterId: enc.Id,
      title: enc.Title,
      theme: f.Theme,
      enemyUnits,
      enemySummary: enc.Enemies.map(
        (e) => `${speciesNames.get(e.Species) ?? e.Species}×${e.Count}`,
      ).join("、"),
      maxLevel,
      maxRank,
      avgHealth,
      avgAttackScale,
      avgDefenseScale,
      gold: enc.Gold,
      humanXp,
      potionUnits,
      gearDrops: [...f.Equipment],
    });
  }

  const chapters: ChapterEconomyRow[] = [];
  for (let ch = 1; ch <= 5; ch++) {
    const startFloor = (ch - 1) * 20 + 1;
    const endFloor = ch * 20;
    const slice = floors.filter((x) => x.floor >= startFloor && x.floor <= endFloor);
    chapters.push({
      chapter: ch,
      startFloor,
      endFloor,
      bosses: slice.filter((x) => x.boss).length,
      gold: slice.reduce((s, x) => s + x.gold, 0),
      humanXp: slice.reduce((s, x) => s + x.humanXp, 0),
      potionUnits: slice.reduce((s, x) => s + x.potionUnits, 0),
      avgHealth: Number(mean(slice.map((x) => x.avgHealth)).toFixed(2)),
      avgAttackScale: Number(mean(slice.map((x) => x.avgAttackScale)).toFixed(2)),
      avgDefenseScale: Number(mean(slice.map((x) => x.avgDefenseScale)).toFixed(2)),
    });
  }

  const souls: SoulAuditRow[] = config.Species.map((s) => {
    const entry = soulMap.get(s.Id)!;
    const status: SoulAuditRow["status"] =
      entry.total === 25 ? "ok" : entry.total < 25 ? "missing" : "excess";
    return {
      speciesId: s.Id,
      name: s.Name,
      tier: config.Rules.Species[s.Id]?.Tier ?? "普通",
      totalSouls: entry.total,
      appearances: entry.appearances,
      firstFloor: entry.firstFloor,
      lastFloor: entry.lastFloor,
      status,
    };
  });
  const soulAnomalies = souls.filter((s) => s.status !== "ok");

  const gearIds = new Set(config.Rules.Equipment.map((g) => g.Id));
  let totalShopGearCost = 0;
  let totalShopPotionCost = 0;
  for (const o of config.Economy.Offers) {
    if (gearIds.has(o.Item) && o.Stock > 0) {
      totalShopGearCost += o.Price * o.Stock;
    } else if (o.Item.startsWith("xp_potion") && o.Stock > 0) {
      totalShopPotionCost += o.Price * o.Stock;
    }
  }

  const issues: string[] = [];
  if (floors.length !== 100) issues.push(`楼层总数应为 100，当前为 ${floors.length}`);
  const bossCount = floors.filter((f) => f.boss).length;
  if (bossCount !== 20) issues.push(`Boss 总数应为 20，当前为 ${bossCount}`);
  for (const a of soulAnomalies) {
    issues.push(
      `魂魄异常：${a.name} (${a.speciesId}) 累计 ${a.totalSouls} 魂（应为 25 魂）`,
    );
  }
  const f100 = config.Encounters.find((e) => e.Id === config.Floors[99]?.Encounter);
  if (f100 && f100.Enemies.some((e) => e.Count > 1 && e.Species === "doomsday_satan")) {
    issues.push("F100 末日撒旦数量超过 1");
  }

  return {
    floorCount: floors.length,
    bossCount,
    speciesCount: config.Species.length,
    speciesWith25Souls: souls.filter((s) => s.status === "ok").length,
    totalGold,
    totalHumanXp,
    totalPotionUnits,
    totalPotionXp: totalPotionUnits * config.Rules.PotionValue,
    totalShopGearCost,
    totalShopPotionCost,
    bossGearDrops,
    floors,
    chapters,
    souls,
    soulAnomalies,
    issues,
  };
}

// ============================================================
// Item B: Baseline vs Draft Config Diff Engine
// ============================================================

export interface DiffEntry {
  id: string;
  category: "character" | "floor" | "skill" | "effect" | "economy";
  entityId: string;
  entityLabel: string;
  fieldLabel: string;
  path: (string | number)[];
  before: unknown;
  after: unknown;
  kind: "changed" | "added" | "removed";
}

const ATTR_LABELS: Record<keyof Attributes, string> = {
  MaxHp: "生命",
  Attack: "攻击",
  Defense: "防御",
  Magic: "法术",
  Resistance: "魔抗",
  CritRate: "暴击",
  Penetration: "穿透",
  Haste: "急速",
  DodgeRate: "闪避",
  Lifesteal: "吸血",
  Tenacity: "韧性",
  EnergyRegen: "充能",
};

function sameVal(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function diffConfigs(baseline: Config, draft: Config): DiffEntry[] {
  const entries: DiffEntry[] = [];
  const push = (entry: Omit<DiffEntry, "id">) => {
    entries.push({ ...entry, id: entry.path.join(".") });
  };
  const charName = (id: string) =>
    id === "hero"
      ? "主角"
      : id === "princess"
        ? "公主"
        : draft.Species.find((s) => s.Id === id)?.Name ??
          baseline.Species.find((s) => s.Id === id)?.Name ??
          id;

  // 1. Characters (Species, Combatants, Profiles)
  const baseSpIds = new Set(baseline.Species.map((s) => s.Id));
  const draftSpIds = new Set(draft.Species.map((s) => s.Id));
  for (const s of draft.Species) {
    if (!baseSpIds.has(s.Id)) {
      push({
        category: "character",
        entityId: s.Id,
        entityLabel: `${s.Name} (${s.Id})`,
        fieldLabel: "新增物种",
        path: ["Species", s.Id],
        before: undefined,
        after: s.Name,
        kind: "added",
      });
    }
  }
  for (const s of baseline.Species) {
    if (!draftSpIds.has(s.Id)) {
      push({
        category: "character",
        entityId: s.Id,
        entityLabel: `${s.Name} (${s.Id})`,
        fieldLabel: "删除物种",
        path: ["Species", s.Id],
        before: s.Name,
        after: undefined,
        kind: "removed",
      });
    }
  }
  const allCharIds = ["hero", "princess", ...draft.Species.map((s) => s.Id)].filter(
    (id) => baseline.Rules.Combatants[id] && draft.Rules.Combatants[id],
  );
  for (const id of allCharIds) {
    const label = `${charName(id)} (${id})`;
    const bc = baseline.Rules.Combatants[id]!;
    const dc = draft.Rules.Combatants[id]!;
    for (const group of ["Base", "Growth"] as const) {
      for (const k of Object.keys(ATTR_LABELS) as (keyof Attributes)[]) {
        if (!sameVal(bc[group][k], dc[group][k])) {
          push({
            category: "character",
            entityId: id,
            entityLabel: label,
            fieldLabel: `${group === "Base" ? "基础" : "成长"} · ${ATTR_LABELS[k]}`,
            path: ["Rules", "Combatants", id, group, k],
            before: bc[group][k],
            after: dc[group][k],
            kind: "changed",
          });
        }
      }
    }
    const bp = baseline.Rules.Profiles[id]!;
    const dp = draft.Rules.Profiles[id]!;
    for (const [field, fieldLabel] of [
      ["Role", "定位"],
      ["Interval", "普攻间隔"],
      ["Cooldown", "自动技能冷却"],
      ["TriggerEvery", "触发普攻次数"],
      ["Auto", "自动技能"],
      ["Ultimate", "大招"],
      ["Passive", "被动名称"],
    ] as const) {
      if (!sameVal(bp[field], dp[field])) {
        push({
          category: "character",
          entityId: id,
          entityLabel: label,
          fieldLabel,
          path: ["Rules", "Profiles", id, field],
          before: bp[field],
          after: dp[field],
          kind: "changed",
        });
      }
    }
    const bSpIdx = baseline.Species.findIndex((s) => s.Id === id);
    const dSpIdx = draft.Species.findIndex((s) => s.Id === id);
    if (bSpIdx >= 0 && dSpIdx >= 0) {
      const bs = baseline.Species[bSpIdx]!;
      const ds = draft.Species[dSpIdx]!;
      if (bs.Name !== ds.Name) {
        push({
          category: "character",
          entityId: id,
          entityLabel: label,
          fieldLabel: "名称",
          path: ["Species", dSpIdx, "Name"],
          before: bs.Name,
          after: ds.Name,
          kind: "changed",
        });
      }
      const bRule = baseline.Rules.Species[id]!;
      const dRule = draft.Rules.Species[id]!;
      for (const [field, fieldLabel] of [
        ["Tier", "品级"],
        ["AttackRange", "射程"],
        ["MoveSpeed", "移速"],
        ["Radius", "碰撞半径"],
      ] as const) {
        if (!sameVal(bRule[field], dRule[field])) {
          push({
            category: "character",
            entityId: id,
            entityLabel: label,
            fieldLabel,
            path: ["Rules", "Species", id, field],
            before: bRule[field],
            after: dRule[field],
            kind: "changed",
          });
        }
      }
    }
  }

  // 2. Floors & Encounters
  for (let i = 0; i < Math.min(baseline.Floors.length, draft.Floors.length); i++) {
    const bf = baseline.Floors[i]!;
    const df = draft.Floors[i]!;
    const bEncIdx = baseline.Encounters.findIndex((e) => e.Id === bf.Encounter);
    const dEncIdx = draft.Encounters.findIndex((e) => e.Id === df.Encounter);
    if (bEncIdx < 0 || dEncIdx < 0) continue;
    const be = baseline.Encounters[bEncIdx]!;
    const de = draft.Encounters[dEncIdx]!;
    const floorLabel = `第${df.Number}关 · ${de.Title}`;
    if (bf.Theme !== df.Theme) {
      push({
        category: "floor",
        entityId: String(df.Number),
        entityLabel: floorLabel,
        fieldLabel: "主题",
        path: ["Floors", i, "Theme"],
        before: bf.Theme,
        after: df.Theme,
        kind: "changed",
      });
    }
    if (!sameVal(bf.Equipment, df.Equipment)) {
      push({
        category: "floor",
        entityId: String(df.Number),
        entityLabel: floorLabel,
        fieldLabel: "首通装备奖励",
        path: ["Floors", i, "Equipment"],
        before: bf.Equipment,
        after: df.Equipment,
        kind: "changed",
      });
    }
    for (const [field, fieldLabel] of [
      ["Title", "关卡名称"],
      ["Gold", "通关金币"],
      ["Difficulty", "难度标签"],
      ["Hint", "关卡提示"],
    ] as const) {
      if (!sameVal(be[field], de[field])) {
        push({
          category: "floor",
          entityId: String(df.Number),
          entityLabel: floorLabel,
          fieldLabel,
          path: ["Encounters", dEncIdx, field],
          before: be[field],
          after: de[field],
          kind: "changed",
        });
      }
    }
    if (be.Enemies.length !== de.Enemies.length) {
      push({
        category: "floor",
        entityId: String(df.Number),
        entityLabel: floorLabel,
        fieldLabel: "敌方编组数量",
        path: ["Encounters", dEncIdx, "Enemies"],
        before: be.Enemies,
        after: de.Enemies,
        kind: "changed",
      });
    } else {
      for (let g = 0; g < de.Enemies.length; g++) {
        const bg = be.Enemies[g]!;
        const dg = de.Enemies[g]!;
        const gPrefix = `敌组${g + 1}(${charName(dg.Species)})`;
        for (const [field, fieldLabel] of [
          ["Species", "物种"],
          ["Count", "数量"],
          ["Level", "等级"],
          ["Rank", "阶数"],
          ["Health", "生命倍率"],
          ["AttackScale", "攻击倍率"],
          ["DefenseScale", "防御倍率"],
          ["Souls", "魂魄"],
          ["Experience", "经验"],
          ["Potions", "小药水"],
          ["PotionsM", "中药水"],
          ["PotionsL", "大药水"],
        ] as const) {
          if (!sameVal(bg[field], dg[field])) {
            push({
              category: "floor",
              entityId: String(df.Number),
              entityLabel: floorLabel,
              fieldLabel: `${gPrefix} · ${fieldLabel}`,
              path: ["Encounters", dEncIdx, "Enemies", g, field],
              before: bg[field],
              after: dg[field],
              kind: "changed",
            });
          }
        }
      }
    }
  }

  // 3. Skills / Actions
  for (const [skillId, dAction] of Object.entries(draft.Rules.Actions)) {
    const bAction = baseline.Rules.Actions[skillId];
    if (!bAction) continue;
    for (const [field, fieldLabel] of [
      ["Windup", "前摇"],
      ["Backswing", "后摇"],
      ["ProjectileSpeed", "弹道速度"],
      ["Lifetime", "持续时间"],
      ["Interruptible", "可被打断"],
      ["Ratios", "技能倍率"],
      ["Bases", "固定值"],
      ["Range", "射程覆盖"],
      ["Radius", "范围半径覆盖"],
      ["Duration", "效果持续覆盖"],
      ["DotRatio", "持续伤害倍率"],
      ["ShieldRatios", "护盾倍率"],
    ] as const) {
      if (!sameVal(bAction[field], dAction[field])) {
        push({
          category: "skill",
          entityId: skillId,
          entityLabel: skillId,
          fieldLabel,
          path: ["Rules", "Actions", skillId, field],
          before: bAction[field],
          after: dAction[field],
          kind: "changed",
        });
      }
    }
  }

  // 4. Shared Effects
  for (const key of Object.keys(effectDefinitions) as EffectKey[]) {
    const bv = baseline.Rules.Effects?.[key];
    const dv = draft.Rules.Effects?.[key];
    if (!sameVal(bv, dv)) {
      push({
        category: "effect",
        entityId: key,
        entityLabel: "共用效果与被动",
        fieldLabel: effectDefinitions[key].label,
        path: ["Rules", "Effects", key],
        before: bv,
        after: dv,
        kind: "changed",
      });
    }
  }

  // 5. Economy (Offers, Inn, StartingGold)
  for (const [field, fieldLabel] of [
    ["StartingGold", "初始金币"],
    ["InnBase", "旅馆基础价"],
    ["InnStep", "旅馆阶段增幅"],
  ] as const) {
    if (!sameVal(baseline.Economy[field], draft.Economy[field])) {
      push({
        category: "economy",
        entityId: field,
        entityLabel: "经济配置",
        fieldLabel,
        path: ["Economy", field],
        before: baseline.Economy[field],
        after: draft.Economy[field],
        kind: "changed",
      });
    }
  }
  for (let i = 0; i < Math.min(baseline.Economy.Offers.length, draft.Economy.Offers.length); i++) {
    const bo = baseline.Economy.Offers[i]!;
    const doOffer = draft.Economy.Offers[i]!;
    if (bo.Id !== doOffer.Id) continue;
    for (const [field, fieldLabel] of [
      ["Price", "售价"],
      ["Stage", "解锁阶段"],
      ["Stock", "库存"],
    ] as const) {
      if (!sameVal(bo[field], doOffer[field])) {
        push({
          category: "economy",
          entityId: doOffer.Id,
          entityLabel: `商店商品 · ${doOffer.Item}`,
          fieldLabel,
          path: ["Economy", "Offers", i, field],
          before: bo[field],
          after: doOffer[field],
          kind: "changed",
        });
      }
    }
  }

  return entries;
}

export function formatDiffValue(v: unknown): string {
  if (v === undefined) return "默认/无";
  if (Array.isArray(v)) {
    if (v.length && typeof v[0] === "object") return `[${v.length} 项]`;
    return v.map((x) => (x === null ? "默认" : String(x))).join(" / ");
  }
  if (typeof v === "boolean") return v ? "是" : "否";
  return String(v);
}

export function formatDiffMarkdown(entries: DiffEntry[]): string {
  if (!entries.length) return "当前草稿与基线完全一致，无数值改动。";
  const lines = [
    `# 翠庭试炼数值改动清单（共 ${entries.length} 项）`,
    "",
    "| 类别 | 对象 | 字段 | 基线值 | 当前草稿 |",
    "| --- | --- | --- | --- | --- |",
  ];
  const catLabel: Record<DiffEntry["category"], string> = {
    character: "角色",
    floor: "关卡",
    skill: "技能",
    effect: "效果",
    economy: "经济",
  };
  for (const e of entries) {
    lines.push(
      `| ${catLabel[e.category]} | ${e.entityLabel} | ${e.fieldLabel} | \`${formatDiffValue(e.before)}\` | \`${formatDiffValue(e.after)}\` |`,
    );
  }
  return lines.join("\n");
}
