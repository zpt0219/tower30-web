import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import raw from "../data/tower/trial.json";
import {
  ARCHETYPE_SPECS,
  DEFAULT_AUDIT_SEEDS,
  PRESET_META_POOLS,
  buildSeedList,
  inspectTrialEconomy,
  mean,
  median,
  runArchetype,
  runSpeciesBenchmark,
  runSymmetricMatchup,
  runTierMetaMatrix,
  summarizeMultiSeed,
  type Archetype,
  type FloorMetric,
  type MetaPoolKey,
  type RunSummary,
  type SingleSeedAudit,
} from "../src/core/audit";
import { validateConfig } from "../src/core/config";
import { TowerEngine, isHuman } from "../src/core/engine";

function getArg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  if (idx < 0) return undefined;
  const next = process.argv[idx + 1];
  return next && !next.startsWith("--") ? next : undefined;
}

const args = process.argv.slice(2);
const showAllFloors = args.includes("--detail");
const workerJsonMode = args.includes("--worker-json");
const benchmarkMode = args.includes("--benchmark");
const metaMode = args.includes("--meta");
const metaPoolArg = getArg("--meta");
const verifyTrialMode = args.includes("--verify-trial");
const seedArg = getArg("--seed");
const seed = seedArg ? Number(seedArg) : DEFAULT_AUDIT_SEEDS[0]!;
const seedsArg = getArg("--seeds");
const seedCount = seedsArg ? Math.max(1, Number(seedsArg)) : 0;
const jobsArg = getArg("--jobs");
const jsonOut = getArg("--json");
const levelArg = getArg("--level");
const rankArg = getArg("--rank");
const exportCheckpointsMode = args.includes("--export-checkpoints");
const exportCheckpointsDir =
  getArg("--export-checkpoints") ??
  (exportCheckpointsMode ? ".tools/checkpoints" : undefined);
const exportGodotBossesDir = getArg("--export-godot-bosses");
const checkpointFloorsArg = getArg("--checkpoint-floors");
const checkpointArchetypesArg = getArg("--checkpoint-archetypes");
const archetypesArg = getArg("--archetypes");

const config = validateConfig(raw, { allowUnknownEnemySpecies: false });

interface CheckpointRecord {
  file: string;
  floor: number;
  boss: boolean;
  title: string;
  archetype: Archetype;
  label: string;
  seed: number;
  configHash: string;
  gold: number;
  shopStage: number;
  heroLv: number;
  princessLv: number | null;
  maxPetLv: number;
  unlockedSpecies: number;
  rank5Species: number;
  bytes: number;
  journalCommands: number;
  restoreMs: number;
}

function selectedArchetypes(): typeof ARCHETYPE_SPECS {
  if (!archetypesArg) return ARCHETYPE_SPECS;
  const set = new Set(archetypesArg.split(",").map((s) => s.trim()));
  return ARCHETYPE_SPECS.filter((s) => set.has(s.id) || set.has(s.slug));
}

function printChapterTable(run: RunSummary) {
  console.log(`\n--- 分章节统计：${run.label} ---`);
  console.log(
    "章节        | 过关 | 均值血量 | 最低血量(关)  | 均值耗时 | 最久(关)    | 阵亡 | 住宿 | 章末金币",
  );
  for (let ch = 0; ch < 5; ch++) {
    const start = ch * 20 + 1;
    const end = (ch + 1) * 20;
    const slice = run.floors.filter((f) => f.floor >= start && f.floor <= end);
    const wins = slice.filter((f) => f.result === "victory");
    if (!slice.length) continue;
    const avgHp = wins.length
      ? `${(wins.reduce((s, f) => s + f.endHpPct, 0) / wins.length).toFixed(1)}%`
      : "-";
    const minRow = wins.reduce<FloorMetric | null>(
      (best, x) => (!best || x.endHpPct < best.endHpPct ? x : best),
      null,
    );
    const maxSecRow = wins.reduce<FloorMetric | null>(
      (best, x) => (!best || x.seconds > best.seconds ? x : best),
      null,
    );
    const avgSec = wins.length
      ? `${(wins.reduce((s, f) => s + f.seconds, 0) / wins.length).toFixed(1)}s`
      : "-";
    const deaths = slice.reduce((s, f) => s + f.deaths, 0);
    const rests = slice.filter((f) => f.rested).length;
    const endGold = slice[slice.length - 1]!.goldAfter;
    console.log(
      `F${String(start).padStart(2, "0")}-F${String(end).padStart(3, " ")} | ${String(wins.length).padStart(2, " ")}/20 | ${avgHp.padStart(8, " ")} | ${(minRow ? `${minRow.endHpPct}% (F${minRow.floor})` : "-").padStart(13, " ")} | ${avgSec.padStart(8, " ")} | ${(maxSecRow ? `${maxSecRow.seconds}s (F${maxSecRow.floor})` : "-").padStart(11, " ")} | ${String(deaths).padStart(4, " ")} | ${String(rests).padStart(4, " ")} | ${String(endGold).padStart(8, " ")}`,
    );
  }
}

function printKeyFloors(run: RunSummary) {
  const rows = showAllFloors
    ? run.floors
    : run.floors.filter(
        (f) =>
          f.boss ||
          f.result !== "victory" ||
          f.endHpPct < 65 ||
          f.deaths > 0 ||
          f.seconds > 40,
      );
  console.log(
    `\n--- ${showAllFloors ? "全100层逐层明细" : "关键波动关卡（Boss / 余血<65% / 有阵亡 / 耗时>40s / 失败）"}：${run.label} ---`,
  );
  console.log(
    "层   | 结果 | 耗时  | 余血   | 死/补 | 宿 | Lv(主/宠) | 金币  | 关卡",
  );
  for (const r of rows) {
    const tag = r.boss ? "◆" : " ";
    console.log(
      `F${String(r.floor).padStart(3, "0")}${tag}| ${r.result === "victory" ? "胜  " : r.result === "flee" ? "超  " : "败  "} | ${String(r.seconds).padStart(5, " ")} | ${`${r.endHpPct}%`.padStart(6, " ")} |  ${r.deaths}/${r.reinforcements}  | ${r.rested ? "宿" : "  "} | ${String(r.heroLv).padStart(2, " ")}/${String(r.maxPetLv).padStart(2, " ")}    | ${String(r.goldAfter).padStart(5, " ")} | ${r.title}`,
    );
  }
}

function runWorkerSeed(targetSeed: number): Promise<SingleSeedAudit> {
  return new Promise((resolve, reject) => {
    const childArgs = [
      process.argv[1]!,
      "--seed",
      String(targetSeed),
      "--worker-json",
    ];
    if (archetypesArg) childArgs.push("--archetypes", archetypesArg);
    const child = spawn(process.execPath, childArgs, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout.on("data", (d: Buffer) => chunks.push(d));
    child.stderr.on("data", (d: Buffer) => errChunks.push(d));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(
          new Error(
            `seed ${targetSeed} exited with ${code}: ${Buffer.concat(errChunks).toString("utf8")}`,
          ),
        );
        return;
      }
      try {
        resolve(
          JSON.parse(Buffer.concat(chunks).toString("utf8")) as SingleSeedAudit,
        );
      } catch (err) {
        reject(err);
      }
    });
  });
}

async function runMultiSeed(seeds: number[], concurrency: number) {
  const results: SingleSeedAudit[] = new Array(seeds.length);
  let cursor = 0;
  async function worker() {
    while (cursor < seeds.length) {
      const idx = cursor++;
      results[idx] = await runWorkerSeed(seeds[idx]!);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, seeds.length) }, () => worker()),
  );

  const specs = selectedArchetypes();
  const aggregates = summarizeMultiSeed(
    results,
    specs.map((s) => s.id),
  );
  console.log(
    `\n=== 翠庭试炼 100层 多种子强度体检 (${seeds.length} seeds, jobs=${Math.min(concurrency, seeds.length)}) ===`,
  );
  console.log(`Seeds: ${seeds.join(", ")}\n`);

  for (const agg of aggregates) {
    const failDist = agg.failDistribution
      .map((x) => `F${x.floor}×${x.count}`)
      .join(", ");
    console.log(`[${agg.archetype}] ${agg.label}`);
    console.log(
      `  通关率: ${agg.passed}/${agg.seeds} (${Math.round(agg.passRate * 100)}%, 全5阶:${agg.rank5Passed}/${agg.passed}) | 通关层数 min/med/max: ${agg.clearedMin}/${agg.clearedMedian.toFixed(0)}/${agg.clearedMax}`,
    );
    console.log(
      `  最低胜场余血 min/med: ${agg.minWinHpMin.toFixed(1)}% / ${agg.minWinHpMedian.toFixed(1)}% | 平均余血 med: ${agg.avgWinHpMedian.toFixed(1)}% | 阵亡 med: ${agg.deathsMedian.toFixed(0)} | 住宿 med: ${agg.restsMedian.toFixed(0)} | 结余金币 med: ${agg.finalGoldMedian.toFixed(0)}`,
    );
    if (failDist) {
      console.log(`  止步分布: ${failDist}`);
    }
  }

  for (const focusId of [
    "smart_princess",
    "optimal_no_princess",
  ] as Archetype[]) {
    const agg = aggregates.find((a) => a.archetype === focusId);
    if (!agg) continue;
    console.log(`\n--- 多种子分章节聚合：${agg.label} ---`);
    console.log(
      "章节        | 全通种子 | 均值血量 | 最低血量(最险关)  | 阵亡均值 | 住宿均值 | 章末金币均值",
    );
    for (const ch of agg.chapters) {
      console.log(
        `F${String(ch.startFloor).padStart(2, "0")}-F${String(ch.endFloor).padStart(3, " ")} | ${String(ch.clearedSeeds).padStart(3, " ")}/${String(ch.totalSeeds).padEnd(4, " ")} | ${`${ch.avgHpPct.toFixed(1)}%`.padStart(8, " ")} | ${(ch.worstFloor ? `${ch.worstHpPct}% (F${ch.worstFloor})` : "-").padStart(17, " ")} | ${ch.avgDeaths.toFixed(1).padStart(8, " ")} | ${ch.avgRests.toFixed(1).padStart(8, " ")} | ${String(ch.avgEndGold).padStart(12, " ")}`,
      );
    }

    console.log(`\n--- 多种子高压榜 Top 12：${agg.label} ---`);
    console.log("层   | 败次/次 | 胜场均血 | 最低余血 | 阵亡合计 | 关卡");
    for (const st of agg.toughFloors) {
      const tag = st.boss ? "◆" : " ";
      const avg = st.attempts > st.fails ? `${st.avgHpPct.toFixed(1)}%` : "-";
      const min = st.attempts > st.fails ? `${st.minHpPct.toFixed(1)}%` : "-";
      console.log(
        `F${String(st.floor).padStart(3, "0")}${tag}| ${String(st.fails).padStart(3, " ")}/${String(st.attempts).padEnd(3, " ")} | ${avg.padStart(8, " ")} | ${min.padStart(8, " ")} | ${String(st.deaths).padStart(8, " ")} | ${st.title}`,
      );
    }
  }

  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(
      jsonOut,
      JSON.stringify({ seeds, aggregates, results }, null, 2),
    );
    console.log(`\n已写入多种子 JSON 报告: ${jsonOut}`);
  }
}

function runBenchmarkCli() {
  const level = levelArg ? Math.max(1, Math.min(50, Number(levelArg))) : 25;
  const rank = rankArg ? Math.max(1, Math.min(5, Number(rankArg))) : 5;
  const report = runSpeciesBenchmark(config, { level, rank, seed });

  console.log(
    `\n=== 翠庭试炼 41物种分职责边际横评 (Lv.${report.level} R${report.rank}, seed=${report.seed}, hash=${report.configHash}) ===\n`,
  );
  console.log(
    "排名 | 物种                  | 品阶 | 职责桶  | 评分  | 同桶比 | 判定 | 整队胜率 | 均余血 | 存活 | 个人DPS | 护盾/s | 躲技 | 控制 | TTK",
  );
  for (let i = 0; i < report.rows.length; i++) {
    const r = report.rows[i]!;
    const label = `${r.name}(${r.id})`;
    console.log(
      `${String(i + 1).padStart(3, " ")}  | ${label.padEnd(21, " ")} | ${r.tier} | ${r.roleBucket.padEnd(7, " ")} | ${r.powerScore.toFixed(1).padStart(5, " ")} | ${`${Math.round(r.tierRatio * 100)}%`.padStart(6, " ")} | ${r.verdict} | ${`${Math.round(r.teamWinRate * 100)}%`.padStart(8, " ")} | ${`${r.teamHpPct}%`.padStart(6, " ")} | ${r.teamAlive.toFixed(1).padStart(4, " ")} | ${r.teamDps.toFixed(1).padStart(7, " ")} | ${r.teamShieldPs.toFixed(1).padStart(6, " ")} | ${r.teamDodges.toFixed(1).padStart(4, " ")} | ${r.teamControls.toFixed(1).padStart(4, " ")} | ${`${r.avgSeconds}s`.padStart(5, " ")}`,
    );
  }

  for (const tier of ["传说", "精英", "普通"]) {
    const slice = report.rows.filter((r) => r.tier === tier);
    if (!slice.length) continue;
    const scores = slice.map((r) => r.powerScore);
    const over = slice.filter((r) => r.verdict === "偏强");
    const under = slice.filter((r) => r.verdict === "偏弱");
    console.log(
      `\n[${tier} · ${slice.length}只] 边际分 min/med/mean/max = ${Math.min(...scores).toFixed(1)} / ${median(scores).toFixed(1)} / ${mean(scores).toFixed(1)} / ${Math.max(...scores).toFixed(1)}`,
    );
    if (over.length) {
      console.log(
        `  偏强 (≥125%): ${over.map((x) => `${x.name}(${x.id}/${x.roleBucket}, ${Math.round(x.tierRatio * 100)}%)`).join("、")}`,
      );
    }
    if (under.length) {
      console.log(
        `  偏弱 (≤78%): ${under.map((x) => `${x.name}(${x.id}/${x.roleBucket}, ${Math.round(x.tierRatio * 100)}%)`).join("、")}`,
      );
    }
  }

  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2));
    console.log(`\n已写入 41 物种横评 JSON: ${jsonOut}`);
  }
}

function runMetaCli() {
  const level = levelArg ? Math.max(1, Math.min(50, Number(levelArg))) : 25;
  const rank = rankArg ? Math.max(1, Math.min(5, Number(rankArg))) : 5;
  const seedsPerSide = seedCount > 0 ? seedCount : 5;
  const pools: MetaPoolKey[] =
    metaPoolArg && Object.hasOwn(PRESET_META_POOLS, metaPoolArg)
      ? [metaPoolArg as MetaPoolKey]
      : ["normal", "elite", "legendary", "mixed_ne", "mixed_all"];

  // Mirror symmetry self-check first
  const mirrorSquad = PRESET_META_POOLS.mixed_all.squads[4]!.members;
  const mirror = runSymmetricMatchup(config, mirrorSquad, mirrorSquad, {
    level,
    rank,
    seedCount: seedsPerSide,
  });
  console.log(
    `\n=== 对称竞技场镜像校准 (Lv.${level} R${rank}, ${mirror.totalGames}局) ===\n  全传说菜刀镜像内战: 双边 ${Math.round(mirror.aWinRate * 100)}% (主场 ${mirror.homeWins}/${mirror.seeds.length}, 客场 ${mirror.awayWins}/${mirror.seeds.length}, 均TTK ${mirror.avgSeconds}s)`,
  );

  const reports = [];
  for (const pool of pools) {
    const r = runTierMetaMatrix(config, pool, { level, rank, seedCount: seedsPerSide });
    reports.push(r);
    console.log(
      `\n=== ${r.title} 圆桌对抗矩阵 (Lv.${r.level} R${r.rank}, 每对阵 ${r.seeds.length * 2} 局, 均TTK=${r.avgTtk}s) ===`,
    );
    console.log(
      `  健康判定: 菜刀受控=${r.verdicts.cleaverControlled ? "PASS" : "FAIL"}(max ${Math.round(r.cleaverMaxWinRate * 100)}%) | 无唯一霸主=${r.verdicts.noDominantRational ? "PASS" : "FAIL"}(max ${Math.round(r.rationalMaxAvgWinRate * 100)}%) | TTK=${r.verdicts.ttkHealthy ? "PASS" : "FAIL"}(${r.avgTtk}s)`,
    );
    const colHeader = r.squads.map((_, j) => `S${j + 1}`.padStart(6, " ")).join(" ");
    console.log(`  阵容                        | ${colHeader} | 胜菜刀 | 合理均 | TTK`);
    r.squads.forEach((sq, i) => {
      const cells = r.matrix[i]!
        .map((c, j) => (i === j ? "   —  " : `${Math.round(c.winRate * 100)}%`.padStart(6, " ")))
        .join(" ");
      const vc = sq.vsCleaverWinRate === null ? "  —  " : `${Math.round(sq.vsCleaverWinRate * 100)}%`.padStart(5, " ");
      console.log(
        `  S${i + 1} ${sq.label.padEnd(23, " ")} | ${cells} | ${vc}  | ${`${Math.round(sq.vsRationalWinRate * 100)}%`.padStart(5, " ")}  | ${`${sq.avgSeconds}s`.padStart(5, " ")}`,
      );
    });
  }

  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(jsonOut, JSON.stringify({ mirror, reports }, null, 2));
    console.log(`\n已写入流派圆桌矩阵 JSON: ${jsonOut}`);
  }
}

function runVerifyTrialCli() {
  const report = inspectTrialEconomy(config);
  console.log("\n=== 翠庭试炼 data/tower/trial.json 只读完整性校验 ===");
  console.log(
    `楼层: ${report.floorCount} | Boss: ${report.bossCount} | 物种: ${report.speciesCount} | 精确25魂物种: ${report.speciesWith25Souls}/${report.speciesCount}`,
  );
  console.log(
    `总金币: ${report.totalGold} | 商店装备总额: ${report.totalShopGearCost} | 商店药水总额: ${report.totalShopPotionCost}`,
  );
  console.log(
    `总人类XP: ${report.totalHumanXp} | 总药水(小瓶折算): ${report.totalPotionUnits} (${report.totalPotionXp} XP) | Boss装备掉落: ${report.bossGearDrops}`,
  );
  console.log("\n分章节汇总:");
  console.log("章节        | Boss | 金币  | 药水(小瓶) | 人类XP | 均HP倍 | 均ATK倍 | 均DEF倍");
  for (const ch of report.chapters) {
    console.log(
      `F${String(ch.startFloor).padStart(2, "0")}-F${String(ch.endFloor).padStart(3, " ")} | ${String(ch.bosses).padStart(4, " ")} | ${String(ch.gold).padStart(5, " ")} | ${String(ch.potionUnits).padStart(10, " ")} | ${String(ch.humanXp).padStart(6, " ")} | ${ch.avgHealth.toFixed(2).padStart(6, " ")} | ${ch.avgAttackScale.toFixed(2).padStart(7, " ")} | ${ch.avgDefenseScale.toFixed(2).padStart(7, " ")}`,
    );
  }
  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2));
    console.log(`\n已写入只读校验 JSON: ${jsonOut}`);
  }
  if (report.issues.length > 0) {
    console.error(`\n[FAIL] 发现 ${report.issues.length} 项配表异常：`);
    for (const issue of report.issues) console.error(`  - ${issue}`);
    process.exit(1);
  }
  console.log("\n[PASS] data/tower/trial.json 结构、魂魄与经济校验全部通过。");
}

function exportCheckpoints(outDir: string) {
  const targetFloors = (checkpointFloorsArg ?? "20,40,60,80,95,100")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 100)
    .sort((a, b) => a - b);
  const targetSet = new Set(targetFloors);
  const maxTarget = targetFloors[targetFloors.length - 1] ?? 100;
  const wantedSpecs = (
    checkpointArchetypesArg ?? "smart_princess,optimal_no_princess"
  )
    .split(",")
    .map((s) => s.trim())
    .map((key) => ARCHETYPE_SPECS.find((s) => s.id === key || s.slug === key))
    .filter((s): s is (typeof ARCHETYPE_SPECS)[number] => !!s);

  fs.mkdirSync(outDir, { recursive: true });
  const records: CheckpointRecord[] = [];

  for (const spec of wantedSpecs) {
    runArchetype(config, spec.id, spec.label, seed, {
      stopAfterFloor: maxTarget,
      onPreBattle: (floor, engine) => {
        if (!targetSet.has(floor)) return;
        const json = engine.serialize();
        const t0 = performance.now();
        const restored = TowerEngine.restore(config, json);
        const restoreMs = Number((performance.now() - t0).toFixed(1));
        const snap = restored.getSnapshot();
        const parsed = JSON.parse(json) as { journal: unknown[] };
        if (snap.floor !== floor) {
          throw new Error(
            `Checkpoint restore floor mismatch: expected ${floor}, got ${snap.floor}`,
          );
        }
        const fileName = `checkpoint-f${String(floor).padStart(2, "0")}-${spec.slug}.json`;
        const filePath = path.join(outDir, fileName);
        fs.writeFileSync(filePath, json, "utf8");
        const enc = config.Encounters[floor - 1]!;
        const hero = snap.members.find((m) => m.id === "hero")!;
        const princess = snap.members.find((m) => m.id === "princess");
        const pets = snap.members.filter((m) => !isHuman(m.id));
        records.push({
          file: fileName,
          floor,
          boss: enc.Boss,
          title: enc.Title,
          archetype: spec.id,
          label: spec.label,
          seed,
          configHash: snap.configHash,
          gold: snap.gold,
          shopStage: snap.shopStage,
          heroLv: hero.level,
          princessLv: princess ? princess.level : null,
          maxPetLv: Math.max(0, ...pets.map((p) => p.level)),
          unlockedSpecies: pets.length,
          rank5Species: pets.filter((p) => p.rank === 5).length,
          bytes: Buffer.byteLength(json, "utf8"),
          journalCommands: parsed.journal.length,
          restoreMs,
        });
      },
    });
  }

  const manifestPath = path.join(outDir, "manifest.json");
  fs.writeFileSync(
    manifestPath,
    JSON.stringify(
      { seed, generatedAt: new Date().toISOString(), records },
      null,
      2,
    ),
    "utf8",
  );

  const lines = [
    "# 翠庭试炼 · 合法章节实玩存档（自动 60Hz 通关导出）",
    "",
    `- 种子: \`${seed}\``,
    `- 用法: 打开游戏「存档」页 -> 「导入存档 JSON」选择任意文件；导入后直接位于该层战前整备页，宠物经验药水支持 100% 无损退还重配。`,
    "",
    "| 文件 | 路线 | 层数与关卡 | 主角/最高宠Lv | 金币 | 商店阶段 | 已收编(5阶) | 体积 | 命令数 | 恢复耗时 |",
    "| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const r of records) {
    lines.push(
      `| \`${r.file}\` | ${r.label} | F${r.floor}${r.boss ? "◆" : ""} ${r.title} | Lv.${r.heroLv} / Lv.${r.maxPetLv} | ${r.gold} | 阶段${r.shopStage} | ${r.unlockedSpecies} (${r.rank5Species}) | ${(r.bytes / 1024).toFixed(1)}KB | ${r.journalCommands} | ${r.restoreMs}ms |`,
    );
  }
  fs.writeFileSync(path.join(outDir, "README.md"), `${lines.join("\n")}\n`, "utf8");

  console.log(
    `\n=== 已导出并校验 ${records.length} 份合法章节存档 -> ${outDir} ===`,
  );
  for (const r of records) {
    console.log(
      `  ${r.file.padEnd(34, " ")} | F${String(r.floor).padStart(3, " ")} | Lv.${String(r.heroLv).padStart(2, " ")}/${String(r.maxPetLv).padStart(2, " ")} | 金币 ${String(r.gold).padStart(5, " ")} | ${(r.bytes / 1024).toFixed(1).padStart(6, " ")}KB | ${String(r.journalCommands).padStart(4, " ")} cmds | restore ${r.restoreMs}ms | hash ${r.configHash}`,
    );
  }
}

async function main() {
  if (verifyTrialMode) {
    runVerifyTrialCli();
    return;
  }

  if (benchmarkMode) {
    runBenchmarkCli();
    return;
  }

  if (metaMode) {
    runMetaCli();
    return;
  }

  if (exportGodotBossesDir) {
    fs.mkdirSync(exportGodotBossesDir, { recursive: true });
    const targetBosses = new Set([10, 20, 100]);
    runArchetype(
      config,
      "smart_princess",
      "正常主力（带公主+集中养宠）",
      seed,
      {
        onPreFinish: (floor, engine) => {
          if (!targetBosses.has(floor)) return;
          const wrapped = JSON.stringify({
            format: "tower30-godot-session",
            version: 1,
            core: engine.serialize(),
            stage: "report",
          });
          const outPath = path.join(
            exportGodotBossesDir,
            `native-boss-${floor}-unclaimed.json`,
          );
          fs.writeFileSync(outPath, wrapped, "utf8");
        },
      },
    );
    console.log(
      `已生成 Godot 100层 Boss 检查点 (F10/F20/F100) -> ${exportGodotBossesDir}`,
    );
    return;
  }

  if (exportCheckpointsDir) {
    exportCheckpoints(exportCheckpointsDir);
    return;
  }

  if (seedCount > 1) {
    const seeds = buildSeedList(seedCount);
    const concurrency = jobsArg
      ? Math.max(1, Number(jobsArg))
      : Math.min(8, seeds.length);
    await runMultiSeed(seeds, concurrency);
    return;
  }

  const runs = selectedArchetypes().map((spec) =>
    runArchetype(config, spec.id, spec.label, seed),
  );

  if (workerJsonMode) {
    process.stdout.write(JSON.stringify({ seed, runs }));
    return;
  }

  console.log(`\n=== 翠庭试炼 100层 强度曲线体检 (seed=${seed}) ===\n`);
  for (const r of runs) {
    const wins = r.floors.filter((f) => f.result === "victory");
    const minHp = wins.length ? Math.min(...wins.map((f) => f.endHpPct)) : 0;
    const minFloor = wins.find((f) => f.endHpPct === minHp)?.floor ?? "-";
    const avgHp = wins.length
      ? (wins.reduce((s, f) => s + f.endHpPct, 0) / wins.length).toFixed(1)
      : "-";
    const maxSec = wins.length ? Math.max(...wins.map((f) => f.seconds)) : 0;
    const maxSecFloor = wins.find((f) => f.seconds === maxSec)?.floor ?? "-";
    const last = r.floors[r.floors.length - 1];
    const status = r.completed
      ? `通关 100/100 (全5阶:${r.allRank5 ? "是" : "否"})`
      : `止步 F${last?.floor} (${last?.result === "flee" ? "超时" : "败北"})`;
    console.log(
      `[${r.archetype}] ${r.label}\n  结果: ${status} | 住宿 ${r.totalRests} 次 | 阵亡 ${r.totalDeaths} 人次 | 最低胜场余血 ${minHp}% (F${minFloor}) | 平均余血 ${avgHp}% | 最久 ${maxSec}s (F${maxSecFloor}) | 结余金币 ${r.finalGold}`,
    );
  }

  const smart = runs.find((r) => r.archetype === "smart_princess");
  const noPrincess = runs.find((r) => r.archetype === "optimal_no_princess");
  if (smart) {
    printChapterTable(smart);
    printKeyFloors(smart);
  }
  if (noPrincess) {
    printChapterTable(noPrincess);
    printKeyFloors(noPrincess);
  }

  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(jsonOut, JSON.stringify({ seed, runs }, null, 2));
    console.log(`\n已写入 JSON 报告: ${jsonOut}`);
  }
}

void main();
