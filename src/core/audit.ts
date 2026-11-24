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
// Item D+: Symmetric 5v5 Arena, Tier Meta Matrix & Role-Aware 41-Species Marginal Benchmark
// ============================================================

export type RoleBucket = "tank" | "support" | "melee" | "ranged";

const SUPPORT_SPECIES = new Set([
  "shaman_orc",
  "wind_bug",
  "twin_rooster",
  "mushroom",
  "ice_ghost",
  "slime",
]);

export function roleBucketOf(config: Config, id: string): RoleBucket {
  const role = config.Rules.Profiles[id]?.Role ?? "melee";
  if (role === "healer" || SUPPORT_SPECIES.has(id)) return "support";
  if (role === "tank") return "tank";
  if (role === "ranged") return "ranged";
  return "melee";
}

export interface SymmetricUnitStat {
  id: string;
  name: string;
  roleBucket: RoleBucket;
  damage: number;
  healing: number;
  absorbed: number;
  dodges: number;
  controls: number;
  surviveRate: number;
}

export interface SymmetricMatchupReport {
  teamA: string[];
  teamB: string[];
  level: number;
  rank: number;
  seeds: number[];
  homeWins: number;
  awayWins: number;
  aWins: number;
  bWins: number;
  totalGames: number;
  aWinRate: number;
  avgSeconds: number;
  aAvgHpPct: number;
  bAvgHpPct: number;
  aAvgAlive: number;
  bAvgAlive: number;
  aUnits: SymmetricUnitStat[];
  bUnits: SymmetricUnitStat[];
}

interface OneWayOutcome {
  allyWin: boolean;
  seconds: number;
  allyHpPct: number;
  enemyHpPct: number;
  allyAlive: number;
  enemyAlive: number;
  allyStats: Map<string, { damage: number; healing: number; absorbed: number; dodges: number; controls: number; alive: boolean }>;
  enemyStats: Map<string, { damage: number; healing: number; absorbed: number; dodges: number; controls: number; alive: boolean }>;
}

/**
 * Runs one 60Hz match with 100% symmetric AI gating:
 * Ally ultimates trigger on 1-tick cadence under the EXACT same condition as enemy ultimates
 * (`!u.action && u.recovery <= 0 && u.silence <= 0 && u.energy >= 1000`), never cancelling in-flight auto skills.
 */
function runOneWaySymmetric(
  config: Config,
  allyIds: readonly string[],
  enemyIds: readonly string[],
  level: number,
  rank: number,
  seed: number,
  maxTicks = 7200,
): OneWayOutcome {
  const cfg = clone(config);
  const enc = cfg.Encounters.find((e) => e.Id === cfg.Floors[0]!.Encounter)!;
  enc.Enemies = enemyIds.map((eId) => ({
    Species: eId,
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
  }));

  const engine = TowerEngine.createPlaytest(cfg, {
    floor: 1,
    seed,
    party: [...allyIds],
    level,
    rank,
    hpPercent: 100,
    energy: 0,
    startingGear: false,
    skillPolicy: "supported-only",
    autoPlay: false,
  });
  engine.dispatch({ type: "begin" });
  engine.dispatch({ type: "start" });

  const seenEventIds = new Set<number>();
  const controlsByUnit = new Map<string, number>();

  for (let t = 0; t < maxTicks; t += 18) {
    engine.advanceSymmetric(18);
    const snap = engine.getSnapshot();
    for (const ev of snap.events) {
      if (seenEventIds.has(ev.id)) continue;
      seenEventIds.add(ev.id);
      if (ev.actor && (ev.kind === "control" || ev.kind === "petrify" || ev.kind === "cancel" || ev.kind === "silence")) {
        controlsByUnit.set(ev.actor, (controlsByUnit.get(ev.actor) ?? 0) + 1);
      }
    }
    if (snap.battle?.result) break;
  }

  for (const ev of engine.getSnapshot().events) {
    if (seenEventIds.has(ev.id)) continue;
    seenEventIds.add(ev.id);
    if (ev.actor && (ev.kind === "control" || ev.kind === "petrify" || ev.kind === "cancel" || ev.kind === "silence")) {
      controlsByUnit.set(ev.actor, (controlsByUnit.get(ev.actor) ?? 0) + 1);
    }
  }

  const fb = engine.getBattleSnapshot()!;
  const allies = fb.units.filter((u) => !u.enemy && !u.summoned);
  const enemies = fb.units.filter((u) => u.enemy && !u.summoned);

  const allyMax = allies.reduce((s, u) => s + u.attributes.MaxHp, 0) || 1;
  const enemyMax = enemies.reduce((s, u) => s + u.attributes.MaxHp, 0) || 1;
  const allyHpPct = (allies.reduce((s, u) => s + Math.max(0, u.hp), 0) / allyMax) * 100;
  const enemyHpPct = (enemies.reduce((s, u) => s + Math.max(0, u.hp), 0) / enemyMax) * 100;

  const allyStats = new Map<string, { damage: number; healing: number; absorbed: number; dodges: number; controls: number; alive: boolean }>();
  for (const u of allies) {
    allyStats.set(u.kind, {
      damage: u.damage,
      healing: u.healing,
      absorbed: u.absorbed,
      dodges: u.dodges,
      controls: controlsByUnit.get(u.id) ?? 0,
      alive: u.hp > 0,
    });
  }
  const enemyStats = new Map<string, { damage: number; healing: number; absorbed: number; dodges: number; controls: number; alive: boolean }>();
  for (const u of enemies) {
    enemyStats.set(u.kind, {
      damage: u.damage,
      healing: u.healing,
      absorbed: u.absorbed,
      dodges: u.dodges,
      controls: controlsByUnit.get(u.id) ?? 0,
      alive: u.hp > 0,
    });
  }

  // Tie-break on timeout by remaining HP%
  const allyWin = fb.result === "victory" || (!fb.result && allyHpPct > enemyHpPct);
  return {
    allyWin,
    seconds: fb.seconds,
    allyHpPct,
    enemyHpPct,
    allyAlive: allies.filter((u) => u.hp > 0).length,
    enemyAlive: enemies.filter((u) => u.hp > 0).length,
    allyStats,
    enemyStats,
  };
}

export function runSymmetricMatchup(
  rawConfig: Config,
  teamA: readonly string[],
  teamB: readonly string[],
  options?: {
    level?: number;
    rank?: number;
    seeds?: number[];
    seedCount?: number;
  },
): SymmetricMatchupReport {
  const config = validateConfig(rawConfig, { allowUnknownEnemySpecies: true });
  const level = options?.level ?? 25;
  const rank = options?.rank ?? 5;
  const seeds = options?.seeds ?? buildSeedList(options?.seedCount ?? 5);
  const nameOf = (id: string) =>
    id === "hero"
      ? "主角"
      : id === "princess"
        ? "公主"
        : config.Species.find((s) => s.Id === id)?.Name ?? id;

  const accA = new Map<string, { damage: number; healing: number; absorbed: number; dodges: number; controls: number; alive: number }>();
  const accB = new Map<string, { damage: number; healing: number; absorbed: number; dodges: number; controls: number; alive: number }>();
  for (const id of teamA) accA.set(id, { damage: 0, healing: 0, absorbed: 0, dodges: 0, controls: 0, alive: 0 });
  for (const id of teamB) accB.set(id, { damage: 0, healing: 0, absorbed: 0, dodges: 0, controls: 0, alive: 0 });

  let homeWins = 0;
  let awayWins = 0;
  let totalSec = 0;
  let aHpSum = 0;
  let bHpSum = 0;
  let aAliveSum = 0;
  let bAliveSum = 0;

  for (const seed of seeds) {
    // Home: A as Ally vs B as Enemy
    const home = runOneWaySymmetric(config, teamA, teamB, level, rank, seed);
    if (home.allyWin) homeWins++;
    totalSec += home.seconds;
    aHpSum += home.allyHpPct;
    bHpSum += home.enemyHpPct;
    aAliveSum += home.allyAlive;
    bAliveSum += home.enemyAlive;
    for (const id of teamA) {
      const st = home.allyStats.get(id);
      const bucket = accA.get(id)!;
      if (st) {
        bucket.damage += st.damage;
        bucket.healing += st.healing;
        bucket.absorbed += st.absorbed;
        bucket.dodges += st.dodges;
        bucket.controls += st.controls;
        if (st.alive) bucket.alive++;
      }
    }
    for (const id of teamB) {
      const st = home.enemyStats.get(id);
      const bucket = accB.get(id)!;
      if (st) {
        bucket.damage += st.damage;
        bucket.healing += st.healing;
        bucket.absorbed += st.absorbed;
        bucket.dodges += st.dodges;
        bucket.controls += st.controls;
        if (st.alive) bucket.alive++;
      }
    }

    // Away: B as Ally vs A as Enemy
    const away = runOneWaySymmetric(config, teamB, teamA, level, rank, seed);
    if (!away.allyWin) awayWins++;
    totalSec += away.seconds;
    aHpSum += away.enemyHpPct;
    bHpSum += away.allyHpPct;
    aAliveSum += away.enemyAlive;
    bAliveSum += away.allyAlive;
    for (const id of teamA) {
      const st = away.enemyStats.get(id);
      const bucket = accA.get(id)!;
      if (st) {
        bucket.damage += st.damage;
        bucket.healing += st.healing;
        bucket.absorbed += st.absorbed;
        bucket.dodges += st.dodges;
        bucket.controls += st.controls;
        if (st.alive) bucket.alive++;
      }
    }
    for (const id of teamB) {
      const st = away.allyStats.get(id);
      const bucket = accB.get(id)!;
      if (st) {
        bucket.damage += st.damage;
        bucket.healing += st.healing;
        bucket.absorbed += st.absorbed;
        bucket.dodges += st.dodges;
        bucket.controls += st.controls;
        if (st.alive) bucket.alive++;
      }
    }
  }

  const totalGames = seeds.length * 2;
  const aWins = homeWins + awayWins;
  const toUnitList = (ids: readonly string[], map: typeof accA): SymmetricUnitStat[] =>
    ids.map((id) => {
      const st = map.get(id)!;
      return {
        id,
        name: nameOf(id),
        roleBucket: roleBucketOf(config, id),
        damage: Math.round(st.damage / totalGames),
        healing: Math.round(st.healing / totalGames),
        absorbed: Math.round(st.absorbed / totalGames),
        dodges: Number((st.dodges / totalGames).toFixed(1)),
        controls: Number((st.controls / totalGames).toFixed(1)),
        surviveRate: Number((st.alive / totalGames).toFixed(2)),
      };
    });

  return {
    teamA: [...teamA],
    teamB: [...teamB],
    level,
    rank,
    seeds: [...seeds],
    homeWins,
    awayWins,
    aWins,
    bWins: totalGames - aWins,
    totalGames,
    aWinRate: Number((aWins / totalGames).toFixed(3)),
    avgSeconds: Number((totalSec / totalGames).toFixed(1)),
    aAvgHpPct: Number((aHpSum / totalGames).toFixed(1)),
    bAvgHpPct: Number((bHpSum / totalGames).toFixed(1)),
    aAvgAlive: Number((aAliveSum / totalGames).toFixed(2)),
    bAvgAlive: Number((bAliveSum / totalGames).toFixed(2)),
    aUnits: toUnitList(teamA, accA),
    bUnits: toUnitList(teamB, accB),
  };
}

export type MetaPoolKey = "normal" | "elite" | "legendary" | "mixed_ne" | "mixed_all";

export interface MetaSquadSpec {
  id: string;
  label: string;
  archetype: "balanced" | "dot" | "dive" | "control" | "cleaver";
  members: readonly string[];
}

export const PRESET_META_POOLS: Record<MetaPoolKey, { title: string; squads: readonly MetaSquadSpec[] }> = {
  normal: {
    title: "普通品阶内部（19只）",
    squads: [
      { id: "n_tank", label: "普通·均衡护盾", archetype: "balanced", members: ["spirit_turtle", "treant", "wind_bug", "eyeball", "scorpion"] },
      { id: "n_dot", label: "普通·毒腐消耗", archetype: "dot", members: ["mudguard", "mushroom", "green_snake", "slime", "gray_bat"] },
      { id: "n_ctrl", label: "普通·控场光环", archetype: "control", members: ["red_crab", "man_eating_flower", "jellyfish", "twin_rooster", "wind_bug"] },
      { id: "n_dive", label: "普通·分身切后", archetype: "dive", members: ["green_ooze", "gray_wolf", "gray_rat", "skeleton", "twin_rooster"] },
      { id: "n_cleaver", label: "普通·纯菜刀(标杆)", archetype: "cleaver", members: ["gray_wolf", "gray_rat", "gray_bat", "eyeball", "jellyfish"] },
    ],
  },
  elite: {
    title: "精英品阶内部（15只）",
    squads: [
      { id: "e_tank", label: "精英·均衡阵地", archetype: "balanced", members: ["rock_beast", "shaman_orc", "sword_shield_orc", "lava_spirit", "emerald_venom_drake"] },
      { id: "e_ctrl", label: "精英·双坦冰毒控", archetype: "control", members: ["thunder_beast", "fluffy_jumper", "ice_ghost", "shaman_orc", "emerald_venom_drake"] },
      { id: "e_dive", label: "精英·分身破盾切后", archetype: "dive", members: ["sword_shield_frog", "sword_shield_orc", "dark_kid", "snake_demon", "shaman_orc"] },
      { id: "e_fire", label: "精英·暴风火域阵", archetype: "dot", members: ["storm_beast", "flame_skeleton", "lava_spirit", "nether_fire", "phantom_bat"] },
      { id: "e_cleaver", label: "精英·纯菜刀(标杆)", archetype: "cleaver", members: ["dark_kid", "lava_spirit", "flame_skeleton", "nether_fire", "phantom_bat"] },
    ],
  },
  legendary: {
    title: "传说品阶内部（7只）",
    squads: [
      { id: "l_guard", label: "传说·法老护阵", archetype: "balanced", members: ["pharaoh_beast", "minotaur", "medusa", "skeleton_lich_king", "nightmare_dragon"] },
      { id: "l_fire", label: "传说·法老火魔阵", archetype: "dot", members: ["pharaoh_beast", "flame_warrior", "doomsday_satan", "skeleton_lich_king", "medusa"] },
      { id: "l_dive", label: "传说·法老霸体切入", archetype: "dive", members: ["pharaoh_beast", "minotaur", "nightmare_dragon", "flame_warrior", "doomsday_satan"] },
      { id: "l_cleaver", label: "传说·5输出菜刀(标杆)", archetype: "cleaver", members: ["medusa", "skeleton_lich_king", "flame_warrior", "nightmare_dragon", "doomsday_satan"] },
    ],
  },
  mixed_ne: {
    title: "普通+精英跨阶混编（34只）",
    squads: [
      { id: "mne_e5", label: "5精英·均衡阵", archetype: "balanced", members: ["rock_beast", "shaman_orc", "sword_shield_orc", "lava_spirit", "emerald_venom_drake"] },
      { id: "mne_mix1", label: "3精英+2普通功能(风翅/树妖)", archetype: "control", members: ["treant", "wind_bug", "thunder_beast", "lava_spirit", "emerald_venom_drake"] },
      { id: "mne_mix2", label: "3精英+2普通功能(双头鸡/青蛇)", archetype: "dot", members: ["fluffy_jumper", "twin_rooster", "green_snake", "shaman_orc", "dark_kid"] },
      { id: "mne_n5", label: "5普通·均衡阵", archetype: "balanced", members: ["spirit_turtle", "treant", "wind_bug", "eyeball", "scorpion"] },
      { id: "mne_ecleaver", label: "5精英·纯菜刀(标杆)", archetype: "cleaver", members: ["dark_kid", "lava_spirit", "flame_skeleton", "nether_fire", "phantom_bat"] },
    ],
  },
  mixed_all: {
    title: "全41物种终局混编",
    squads: [
      { id: "ma_guard", label: "混编·法老萨满均衡", archetype: "balanced", members: ["pharaoh_beast", "shaman_orc", "skeleton_lich_king", "nightmare_dragon", "emerald_venom_drake"] },
      { id: "ma_dive", label: "混编·双魔抗分身切后", archetype: "dive", members: ["pharaoh_beast", "fluffy_jumper", "minotaur", "nightmare_dragon", "dark_kid"] },
      { id: "ma_dot", label: "混编·美杜莎冰毒消耗", archetype: "dot", members: ["pharaoh_beast", "ice_ghost", "medusa", "skeleton_lich_king", "emerald_venom_drake"] },
      { id: "ma_bruiser", label: "混编·牛头破盾强攻", archetype: "control", members: ["minotaur", "flame_warrior", "doomsday_satan", "sword_shield_orc", "shaman_orc"] },
      { id: "ma_lcleaver", label: "5传说·纯菜刀(标杆)", archetype: "cleaver", members: ["medusa", "skeleton_lich_king", "flame_warrior", "nightmare_dragon", "doomsday_satan"] },
    ],
  },
};

export interface MetaMatrixCell {
  winRate: number;
  aWins: number;
  totalGames: number;
  avgSeconds: number;
}

export interface MetaSquadSummary {
  id: string;
  label: string;
  archetype: MetaSquadSpec["archetype"];
  members: readonly string[];
  overallWinRate: number;
  vsRationalWinRate: number;
  vsCleaverWinRate: number | null;
  avgSeconds: number;
}

export interface TierMetaMatrixReport {
  pool: MetaPoolKey;
  title: string;
  level: number;
  rank: number;
  seeds: number[];
  squads: MetaSquadSummary[];
  matrix: MetaMatrixCell[][];
  avgTtk: number;
  cleaverMaxWinRate: number;
  rationalMaxAvgWinRate: number;
  verdicts: {
    cleaverControlled: boolean;
    noDominantRational: boolean;
    ttkHealthy: boolean;
  };
}

export function runTierMetaMatrix(
  rawConfig: Config,
  pool: MetaPoolKey,
  options?: {
    level?: number;
    rank?: number;
    seedCount?: number;
    onProgress?: (done: number, total: number, label: string) => void;
  },
): TierMetaMatrixReport {
  const config = validateConfig(rawConfig, { allowUnknownEnemySpecies: true });
  const specPool = PRESET_META_POOLS[pool];
  const level = options?.level ?? 25;
  const rank = options?.rank ?? 5;
  const seeds = buildSeedList(options?.seedCount ?? 5);
  const squads = specPool.squads;
  const n = squads.length;
  const totalPairs = (n * (n - 1)) / 2;
  let donePairs = 0;

  const matrix: MetaMatrixCell[][] = Array.from({ length: n }, () =>
    Array.from({ length: n }, () => ({ winRate: 0.5, aWins: 0, totalGames: 0, avgSeconds: 0 })),
  );

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = squads[i]!;
      const b = squads[j]!;
      const res = runSymmetricMatchup(config, a.members, b.members, { level, rank, seeds });
      matrix[i]![j] = {
        winRate: res.aWinRate,
        aWins: res.aWins,
        totalGames: res.totalGames,
        avgSeconds: res.avgSeconds,
      };
      matrix[j]![i] = {
        winRate: Number((1 - res.aWinRate).toFixed(3)),
        aWins: res.bWins,
        totalGames: res.totalGames,
        avgSeconds: res.avgSeconds,
      };
      donePairs++;
      options?.onProgress?.(donePairs, totalPairs, `${a.label} vs ${b.label}`);
    }
  }

  const cleaverIdx = squads.findIndex((s) => s.archetype === "cleaver");
  const allPairTtks: number[] = [];
  const summaries: MetaSquadSummary[] = squads.map((sq, i) => {
    const others = matrix[i]!.filter((_, j) => j !== i);
    const rationalOthers = matrix[i]!.filter((_, j) => j !== i && j !== cleaverIdx);
    const overallWinRate = Number(mean(others.map((c) => c.winRate)).toFixed(3));
    const vsRationalWinRate = Number(
      mean(rationalOthers.map((c) => c.winRate)).toFixed(3),
    );
    const vsCleaverWinRate =
      cleaverIdx >= 0 && cleaverIdx !== i ? matrix[i]![cleaverIdx]!.winRate : null;
    const avgSeconds = Number(mean(others.map((c) => c.avgSeconds)).toFixed(1));
    for (let j = i + 1; j < n; j++) allPairTtks.push(matrix[i]![j]!.avgSeconds);
    return {
      id: sq.id,
      label: sq.label,
      archetype: sq.archetype,
      members: sq.members,
      overallWinRate,
      vsRationalWinRate,
      vsCleaverWinRate,
      avgSeconds,
    };
  });

  const avgTtk = Number(mean(allPairTtks).toFixed(1));
  const rationalList = summaries.filter((s) => s.archetype !== "cleaver" && s.id !== "mne_n5");
  const cleaverMaxWinRate =
    cleaverIdx >= 0
      ? Number(
          Math.max(
            0,
            ...rationalList.map((r) => 1 - (r.vsCleaverWinRate ?? 0.5)),
          ).toFixed(3),
        )
      : 0;
  const rationalMaxAvgWinRate = Number(
    Math.max(0, ...rationalList.map((r) => r.vsRationalWinRate)).toFixed(3),
  );
  const minTtk = rank >= 5 ? 14 : rank >= 3 ? 12 : 10;
  const maxTtk = 25;

  return {
    pool,
    title: specPool.title,
    level,
    rank,
    seeds,
    squads: summaries,
    matrix,
    avgTtk,
    cleaverMaxWinRate,
    rationalMaxAvgWinRate,
    verdicts: {
      cleaverControlled: cleaverMaxWinRate <= (rank >= 3 ? 0.38 : 0.42),
      noDominantRational: rationalMaxAvgWinRate <= 0.75,
      ttkHealthy: avgTtk >= minTtk && avgTtk <= maxTtk,
    },
  };
}

export interface SpeciesBenchmarkRow {
  id: string;
  name: string;
  tier: string;
  role: string;
  roleBucket: RoleBucket;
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
  teamWinRate: number;
  teamHpPct: number;
  teamAlive: number;
  allyDps: number;
  avgSeconds: number;
  teamDamage: number;
  teamHealing: number;
  teamAbsorbed: number;
  teamDps: number;
  teamHps: number;
  teamShieldPs: number;
  teamDodges: number;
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
  const validSpecies = new Set(config.Species.map((s) => s.Id));

  // Role-balanced tier templates for marginal slot substitution (symmetric 5v5!)
  const tierTemplates: Record<
    string,
    { slots: Record<RoleBucket, string[]>; opponents: readonly (readonly string[])[] }
  > = {
    普通: {
      slots: {
        tank: ["spirit_turtle", "treant"],
        support: ["wind_bug", "mushroom"],
        melee: ["scorpion", "gray_wolf"],
        ranged: ["eyeball", "green_snake"],
      },
      opponents: [
        ["treant", "mushroom", "scorpion", "eyeball", "wind_bug"],
        ["gray_wolf", "gray_rat", "gray_bat", "eyeball", "jellyfish"],
      ],
    },
    精英: {
      slots: {
        tank: ["rock_beast", "thunder_beast"],
        support: ["shaman_orc", "ice_ghost"],
        melee: ["sword_shield_orc", "dark_kid"],
        ranged: ["lava_spirit", "emerald_venom_drake"],
      },
      opponents: [
        ["thunder_beast", "shaman_orc", "sword_shield_orc", "lava_spirit", "emerald_venom_drake"],
        ["dark_kid", "lava_spirit", "flame_skeleton", "nether_fire", "phantom_bat"],
      ],
    },
    传说: {
      slots: {
        tank: ["pharaoh_beast", "rock_beast"],
        support: ["shaman_orc", "ice_ghost"],
        melee: ["nightmare_dragon", "minotaur"],
        ranged: ["skeleton_lich_king", "medusa"],
      },
      opponents: [
        ["pharaoh_beast", "shaman_orc", "minotaur", "skeleton_lich_king", "nightmare_dragon"],
        ["medusa", "skeleton_lich_king", "flame_warrior", "nightmare_dragon", "doomsday_satan"],
      ],
    },
  };

  const benchSeeds = [seed, seed + 1009];
  const tempRows: Omit<SpeciesBenchmarkRow, "tierMedianScore" | "tierRatio" | "verdict">[] = [];
  const total = config.Species.length;

  for (let idx = 0; idx < total; idx++) {
    const sp = config.Species[idx]!;
    const id = sp.Id;
    const spRule = config.Rules.Species[id]!;
    const profile = config.Rules.Profiles[id]!;
    const bucket = roleBucketOf(config, id);
    const attrs = combatantAttributes(config, id, level, [], rank);
    const tpl = tierTemplates[spRule.Tier] ?? tierTemplates["精英"]!;

    // Build a role-balanced 5-unit squad with `id` occupying its own role slot
    const squad: string[] = [id];
    const fillOrder: RoleBucket[] =
      bucket === "tank"
        ? ["support", "melee", "ranged", "ranged"]
        : bucket === "support"
          ? ["tank", "melee", "ranged", "melee"]
          : bucket === "melee"
            ? ["tank", "support", "ranged", "ranged"]
            : ["tank", "support", "melee", "tank"];

    for (const need of fillOrder) {
      const pick = tpl.slots[need].find((x) => validSpecies.has(x) && !squad.includes(x));
      if (pick) squad.push(pick);
    }
    for (const fallback of config.Species) {
      if (squad.length >= 5) break;
      if (!squad.includes(fallback.Id)) squad.push(fallback.Id);
    }

    let totalWins = 0;
    let totalGames = 0;
    let hpPctSum = 0;
    let aliveSum = 0;
    let secSum = 0;
    let selfDmg = 0;
    let selfHeal = 0;
    let selfAbs = 0;
    let selfDodges = 0;
    let selfControls = 0;
    let selfSurvive = 0;
    let allyDmg = 0;

    for (const rawOpp of tpl.opponents) {
      const opp = rawOpp.filter((x) => validSpecies.has(x));
      if (opp.length === 0) continue;
      const res = runSymmetricMatchup(config, squad, opp, {
        level,
        rank,
        seeds: benchSeeds,
      });
      totalWins += res.aWins;
      totalGames += res.totalGames;
      hpPctSum += res.aAvgHpPct;
      aliveSum += res.aAvgAlive;
      secSum += res.avgSeconds;

      const me = res.aUnits.find((u) => u.id === id);
      if (me) {
        selfDmg += me.damage;
        selfHeal += me.healing;
        selfAbs += me.absorbed;
        selfDodges += me.dodges;
        selfControls += me.controls;
        selfSurvive += me.surviveRate;
      }
      allyDmg += res.aUnits
        .filter((u) => u.id !== id)
        .reduce((s, u) => s + u.damage, 0);
    }

    const oppCount = Math.max(1, tpl.opponents.length);
    const teamWinRate = totalGames ? totalWins / totalGames : 0;
    const teamHpPct = hpPctSum / oppCount;
    const teamAlive = aliveSum / oppCount;
    const avgSeconds = Math.max(1, secSum / oppCount);
    const avgDmg = selfDmg / oppCount;
    const avgHeal = selfHeal / oppCount;
    const avgAbs = selfAbs / oppCount;
    const avgDodges = selfDodges / oppCount;
    const avgControls = selfControls / oppCount;
    const avgSurvive = selfSurvive / oppCount;
    const teamDps = avgDmg / avgSeconds;
    const teamHps = avgHeal / avgSeconds;
    const teamShieldPs = avgAbs / avgSeconds;
    const allyDps = allyDmg / oppCount / avgSeconds;

    // Role-aware marginal team power score:
    // Tank & Support are scored primarily on team win rate, team survival, team HP%, ally DPS amp & utility — NOT personal DPS!
    const powerScore = Number(
      (
        bucket === "tank"
          ? teamWinRate * 58 +
            teamHpPct * 0.35 +
            teamAlive * 6.5 +
            teamShieldPs * 0.12 +
            avgControls * 2.5 +
            avgSurvive * 6
          : bucket === "support"
            ? teamWinRate * 56 +
              teamHpPct * 0.32 +
              teamAlive * 5.5 +
              allyDps * 0.035 +
              teamHps * 0.15 +
              avgControls * 2.5
            : teamWinRate * 52 +
              teamHpPct * 0.22 +
              teamDps * 0.12 +
              avgDodges * 1.5 +
              avgControls * 2.0 +
              avgSurvive * 5
      ).toFixed(1),
    );

    tempRows.push({
      id,
      name: sp.Name,
      tier: spRule.Tier,
      role: profile.Role,
      roleBucket: bucket,
      level,
      rank,
      maxHp: attrs.MaxHp,
      attack: attrs.Attack,
      magic: attrs.Magic,
      defense: attrs.Defense,
      resistance: attrs.Resistance,
      duelWins: totalWins,
      duelTotal: totalGames,
      duelWinRate: Number(teamWinRate.toFixed(2)),
      duelDps: Number(teamDps.toFixed(1)),
      duelHps: Number(teamHps.toFixed(1)),
      teamWinRate: Number(teamWinRate.toFixed(3)),
      teamHpPct: Number(teamHpPct.toFixed(1)),
      teamAlive: Number(teamAlive.toFixed(2)),
      allyDps: Number(allyDps.toFixed(1)),
      avgSeconds: Number(avgSeconds.toFixed(1)),
      teamDamage: Math.round(avgDmg),
      teamHealing: Math.round(avgHeal),
      teamAbsorbed: Math.round(avgAbs),
      teamDps: Number(teamDps.toFixed(1)),
      teamHps: Number(teamHps.toFixed(1)),
      teamShieldPs: Number(teamShieldPs.toFixed(1)),
      teamDodges: Number(avgDodges.toFixed(1)),
      teamControls: Number(avgControls.toFixed(1)),
      teamWin: teamWinRate >= 0.5,
      teamSurvived: avgSurvive >= 0.5,
      powerScore,
    });
    options?.onProgress?.(idx + 1, total, id);
  }

  // Group by (Tier × RoleBucket) so tanks compare to tanks, supports to supports, DPS to DPS!
  const bucketMedians = new Map<string, number>();
  const tierMedians = new Map<string, number>();
  for (const tier of new Set(tempRows.map((r) => r.tier))) {
    const tScores = tempRows.filter((r) => r.tier === tier).map((r) => r.powerScore);
    tierMedians.set(tier, Math.max(1, median(tScores)));
    for (const bucket of ["tank", "support", "melee", "ranged"] as RoleBucket[]) {
      const bScores = tempRows
        .filter((r) => r.tier === tier && r.roleBucket === bucket)
        .map((r) => r.powerScore);
      if (bScores.length >= 2) {
        bucketMedians.set(`${tier}|${bucket}`, Math.max(1, median(bScores)));
      }
    }
  }

  const rows: SpeciesBenchmarkRow[] = tempRows
    .map((r) => {
      const refMed = bucketMedians.get(`${r.tier}|${r.roleBucket}`) ?? tierMedians.get(r.tier) ?? 1;
      const tierMedianScore = Number(refMed.toFixed(1));
      const tierRatio = Number((r.powerScore / tierMedianScore).toFixed(2));
      const verdict: SpeciesBenchmarkRow["verdict"] =
        tierRatio >= 1.25 ? "偏强" : tierRatio <= 0.78 ? "偏弱" : "正常";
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
    duelOpponents: ["对称5v5标准阵", "对称5v5菜刀阵"],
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
