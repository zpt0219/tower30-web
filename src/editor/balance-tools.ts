import {
  ARCHETYPE_SPECS,
  PRESET_META_POOLS,
  buildSeedList,
  diffConfigs,
  formatDiffMarkdown,
  formatDiffValue,
  inspectTrialEconomy,
  type Archetype,
  type ArchetypeAggregate,
  type DiffEntry,
  type MetaPoolKey,
  type RoleBucket,
  type SingleSeedAudit,
  type SpeciesBenchmarkReport,
  type SpeciesBenchmarkRow,
  type SymmetricMatchupReport,
  type TierMetaMatrixReport,
} from "../core/audit";
import { validateConfig, type Config } from "../core/config";
import { clone } from "../core/math";
import { setPath } from "./project";

const esc = (v: unknown) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );

type AuditSubTab = "campaign" | "benchmark" | "meta";
type BenchSort =
  | "powerScore"
  | "teamWinRate"
  | "teamHpPct"
  | "teamDps"
  | "teamHps"
  | "teamShieldPs"
  | "teamDodges"
  | "teamControls"
  | "tierRatio";

const BUCKET_LABELS: Record<RoleBucket, string> = {
  tank: "前排坦克",
  support: "辅助控场",
  melee: "近战输出",
  ranged: "远程输出",
};

export class BalanceTools {
  // Overview tab state
  private overviewChapter = 0; // 0 = all, 1..5 = chapter
  private overviewBossOnly = false;
  private scaleStart = 1;
  private scaleEnd = 100;
  private scaleScope: "all" | "boss" | "normal" = "all";
  private scaleHp = 1;
  private scaleAtk = 1;
  private scaleDef = 1;
  private scaleGold = 1;

  // Audit & Benchmark tab state
  private subTab: AuditSubTab = "campaign";
  private worker: Worker | null = null;
  private progress = { done: 0, total: 0, label: "" };
  private campaignSeedCount = 1;
  private campaignCompareBaseline = false;
  private campaignArchetypes = new Set<Archetype>(ARCHETYPE_SPECS.map((s) => s.id));
  private campaignResult: {
    seeds: number[];
    aSummary: ArchetypeAggregate[] | null;
    bSummary: ArchetypeAggregate[];
    aResults: SingleSeedAudit[] | null;
    bResults: SingleSeedAudit[];
    bHash: string;
  } | null = null;

  private benchLevel = 25;
  private benchRank = 5;
  private benchCompareBaseline = false;
  private benchTierFilter = "all";
  private benchRoleFilter: "all" | RoleBucket = "all";
  private benchSort: BenchSort = "powerScore";
  private benchResult: {
    report: SpeciesBenchmarkReport;
    baselineReport: SpeciesBenchmarkReport | null;
  } | null = null;

  // Meta Matrix + Custom Symmetric 5v5 state
  private metaPool: MetaPoolKey = "normal";
  private metaLevel = 25;
  private metaRank = 5;
  private metaSeeds = 5;
  private metaResult: TierMetaMatrixReport | null = null;

  private customTeamA: string[] = [
    "pharaoh_beast",
    "shaman_orc",
    "skeleton_lich_king",
    "nightmare_dragon",
    "emerald_venom_drake",
  ];
  private customTeamB: string[] = [
    "medusa",
    "skeleton_lich_king",
    "flame_warrior",
    "nightmare_dragon",
    "doomsday_satan",
  ];
  private customLevel = 25;
  private customRank = 5;
  private customSeeds = 5;
  private customResult: SymmetricMatchupReport | null = null;

  // Diff tab state
  private diffCategory: "all" | DiffEntry["category"] = "all";

  constructor(
    private readonly baseline: Config,
    private readonly changed: () => void,
    private readonly notify: (message: string) => void,
    private readonly download: (data: unknown, name: string) => void,
    private readonly onJumpFloor: (floor: number) => void,
    private readonly onJumpCharacter: (id: string) => void,
    private readonly onJumpSkill: (id: string) => void,
    private readonly onMutateSource: (
      mutator: (src: Record<string, unknown>) => string | void,
      msg?: string,
    ) => void,
  ) {}

  cancel() {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
      this.progress = { done: 0, total: 0, label: "已取消运行" };
      this.changed();
    }
  }

  computeDiff(draft: Config): DiffEntry[] {
    return diffConfigs(this.baseline, draft);
  }

  // ============================================================
  // 1. 100-Floor Overview + Batch Scaler + Economy / Soul Audit
  // ============================================================
  renderOverview(draft: Config): string {
    const report = inspectTrialEconomy(draft);
    const rows = report.floors.filter(
      (f) =>
        (!this.overviewChapter || f.chapter === this.overviewChapter) &&
        (!this.overviewBossOnly || f.boss),
    );
    const soulBadgeClass = report.soulAnomalies.length ? "bt-badge-err" : "bt-badge-ok";
    const gearNames = new Map(draft.Rules.Equipment.map((g) => [g.Id, g.Name]));

    return `<section class="bt-panel">
      <div class="bt-head">
        <div>
          <p class="eyebrow">100-FLOOR CURVE & ECONOMY</p>
          <h2>百层数值总览 · 批量缩放 · 魂魄与经济校验</h2>
        </div>
        <button data-bt-action="export-overview">导出百层总览 JSON</button>
      </div>

      <div class="bt-kpi-grid">
        <article><span>楼层 / Boss</span><strong>${report.floorCount} 层 / ${report.bossCount} Boss</strong><small>每5层1首领</small></article>
        <article class="${soulBadgeClass}"><span>41物种满25魂校验</span><strong>${report.speciesWith25Souls} / ${report.speciesCount}</strong><small>${report.soulAnomalies.length ? `${report.soulAnomalies.length} 物种魂魄异常` : "全部精确 25 魂"}</small></article>
        <article><span>全塔通关金币</span><strong>◈ ${report.totalGold}</strong><small>商店装 ${report.totalShopGearCost} + 药水 ${report.totalShopPotionCost}</small></article>
        <article><span>全塔经验与药水</span><strong>${report.totalPotionUnits} 瓶</strong><small>药水 ${report.totalPotionXp} XP · 人类 ${report.totalHumanXp} XP</small></article>
      </div>

      ${
        report.issues.length
          ? `<div class="bt-alert-box"><b>配表完整性预警（${report.issues.length}项）</b><ul>${report.issues.slice(0, 12).map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`
          : ""
      }

      <div class="bt-box">
        <h3>按章 / 区间批量缩放敌方倍率与金币</h3>
        <div class="bt-scale-presets">
          ${[
            [1, 20, "第1章 (F1-20)"],
            [21, 40, "第2章 (F21-40)"],
            [41, 60, "第3章 (F41-60)"],
            [61, 80, "第4章 (F61-80)"],
            [81, 100, "第5章 (F81-100)"],
            [1, 100, "全100层"],
          ]
            .map(
              ([s, e, label]) =>
                `<button data-bt-action="scale-preset" data-id="${s}:${e}" class="${this.scaleStart === s && this.scaleEnd === e ? "active" : ""}">${label}</button>`,
            )
            .join("")}
        </div>
        <div class="bt-scale-form">
          <label class="wb-field"><span>起始层</span><input type="number" data-bt-input="scaleStart" min="1" max="100" value="${this.scaleStart}"></label>
          <label class="wb-field"><span>结束层</span><input type="number" data-bt-input="scaleEnd" min="1" max="100" value="${this.scaleEnd}"></label>
          <label class="wb-field"><span>作用范围</span><select data-bt-input="scaleScope"><option value="all" ${this.scaleScope === "all" ? "selected" : ""}>全部关卡</option><option value="boss" ${this.scaleScope === "boss" ? "selected" : ""}>仅 Boss 关</option><option value="normal" ${this.scaleScope === "normal" ? "selected" : ""}>仅常规关</option></select></label>
          <label class="wb-field"><span>生命倍率 ×</span><input type="number" data-bt-input="scaleHp" min="0.2" max="5" step="0.05" value="${this.scaleHp}"></label>
          <label class="wb-field"><span>攻击倍率 ×</span><input type="number" data-bt-input="scaleAtk" min="0.2" max="5" step="0.05" value="${this.scaleAtk}"></label>
          <label class="wb-field"><span>防御倍率 ×</span><input type="number" data-bt-input="scaleDef" min="0.2" max="5" step="0.05" value="${this.scaleDef}"></label>
          <label class="wb-field"><span>金币 ×</span><input type="number" data-bt-input="scaleGold" min="0.2" max="5" step="0.05" value="${this.scaleGold}"></label>
          <button class="primary" data-bt-action="apply-scale">应用批量缩放</button>
        </div>
      </div>

      <div class="bt-two-col">
        <div class="bt-box">
          <h3>分章节数值与经济汇总</h3>
          <div class="bt-table-wrap">
            <table class="bt-table">
              <thead><tr><th>章节</th><th>金币</th><th>药水(小瓶)</th><th>人类XP</th><th>均HP倍</th><th>均ATK倍</th><th>均DEF倍</th></tr></thead>
              <tbody>
                ${report.chapters
                  .map(
                    (c) =>
                      `<tr><th>第${c.chapter}章 (F${c.startFloor}-${c.endFloor})</th><td>${c.gold}</td><td>${c.potionUnits}</td><td>${c.humanXp}</td><td>${c.avgHealth}</td><td>${c.avgAttackScale}</td><td>${c.avgDefenseScale}</td></tr>`,
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        </div>

        <details class="bt-box" ${report.soulAnomalies.length ? "open" : ""}>
          <summary><b>41 物种魂魄分布校验（${report.soulAnomalies.length ? `⚠️ ${report.soulAnomalies.length} 项异常` : "✓ 全员精确 25 魂"}）</b></summary>
          <div class="bt-table-wrap bt-tall-scroll">
            <table class="bt-table">
              <thead><tr><th>物种</th><th>品级</th><th>累计魂魄</th><th>出场次</th><th>层数范围</th></tr></thead>
              <tbody>
                ${report.souls
                  .map(
                    (s) =>
                      `<tr class="${s.status !== "ok" ? "bt-row-err" : ""}"><th><button class="bt-link" data-bt-action="jump-char" data-id="${esc(s.speciesId)}">${esc(s.name)}</button></th><td>${esc(s.tier)}</td><td><b>${s.totalSouls}</b> / 25</td><td>${s.appearances}</td><td>F${s.firstFloor}–F${s.lastFloor}</td></tr>`,
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        </details>
      </div>

      <details class="bt-box">
        <summary><b>商店售价 / 旅馆经济速调（共 ${draft.Economy.Offers.length} 项商品 · 初始金币 ${draft.Economy.StartingGold}）</b></summary>
        <div class="bt-scale-form" style="margin-top:10px">
          <label class="wb-field"><span>初始金币</span><input type="number" data-bt-econ="StartingGold" min="0" max="10000" value="${draft.Economy.StartingGold}"></label>
          <label class="wb-field"><span>旅馆基础价</span><input type="number" data-bt-econ="InnBase" min="1" max="1000" value="${draft.Economy.InnBase}"></label>
          <label class="wb-field"><span>旅馆阶段加价</span><input type="number" data-bt-econ="InnStep" min="0" max="500" value="${draft.Economy.InnStep}"></label>
        </div>
        <div class="bt-table-wrap bt-tall-scroll">
          <table class="bt-table">
            <thead><tr><th>商品</th><th>阶段</th><th>售价</th><th>库存(-1无限)</th></tr></thead>
            <tbody>
              ${draft.Economy.Offers.map(
                (o, i) =>
                  `<tr><th>${esc(gearNames.get(o.Item) ?? o.Item)} <small>${esc(o.Id)}</small></th><td><input class="bt-cell-input" type="number" data-bt-offer="${i}:Stage" min="0" max="10" value="${o.Stage}"></td><td><input class="bt-cell-input" type="number" data-bt-offer="${i}:Price" min="1" max="10000" value="${o.Price}"></td><td><input class="bt-cell-input" type="number" data-bt-offer="${i}:Stock" min="-1" max="1000" value="${o.Stock}"></td></tr>`,
              ).join("")}
            </tbody>
          </table>
        </div>
      </details>

      <div class="bt-box">
        <div class="bt-row-between">
          <h3>逐层数值明细（共 ${rows.length} 层，点击层号直接跳转编辑）</h3>
          <div class="bt-filter-row">
            ${[0, 1, 2, 3, 4, 5]
              .map(
                (ch) =>
                  `<button data-bt-action="ov-ch" data-id="${ch}" class="${this.overviewChapter === ch ? "active" : ""}">${ch === 0 ? "全100层" : `第${ch}章`}</button>`,
              )
              .join("")}
            <button data-bt-action="ov-boss" class="${this.overviewBossOnly ? "active" : ""}">仅看 Boss (20)</button>
          </div>
        </div>
        <div class="bt-table-wrap bt-floor-scroll">
          <table class="bt-table">
            <thead><tr><th>层</th><th>关卡名称</th><th>敌方阵容</th><th>最高Lv/阶</th><th>均HP/ATK/DEF倍</th><th>金币</th><th>药水</th><th>首通装备</th></tr></thead>
            <tbody>
              ${rows
                .map(
                  (r) =>
                    `<tr class="${r.boss ? "bt-row-boss" : ""}"><th><button class="bt-link" data-bt-action="jump-floor" data-id="${r.floor}">F${String(r.floor).padStart(2, "0")}${r.boss ? "◆" : ""}</button></th><td>${esc(r.title)}</td><td class="bt-wrap-cell">${esc(r.enemySummary)}</td><td>Lv.${r.maxLevel} / ${r.maxRank}阶</td><td>${r.avgHealth} / ${r.avgAttackScale} / ${r.avgDefenseScale}</td><td>${r.gold}</td><td>${r.potionUnits}</td><td>${esc(r.gearDrops.map((id) => gearNames.get(id) ?? id).join("、") || "—")}</td></tr>`,
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    </section>`;
  }

  // ============================================================
  // 2. 100-Floor Progression Audit (A) + 41-Species Benchmark (D)
  // ============================================================
  renderAudit(draft: Config): string {
    const running = !!this.worker;
    const progressBar = running
      ? `<div class="bt-progress"><div class="bt-row-between"><b>${esc(this.progress.label || "后台模拟运行中…")}</b><span>${this.progress.done} / ${this.progress.total}</span></div><progress max="${Math.max(1, this.progress.total)}" value="${this.progress.done}"></progress></div>`
      : "";

    return `<section class="bt-panel">
      <div class="bt-head">
        <div>
          <p class="eyebrow">BALANCE AUDIT & SPECIES BENCHMARK</p>
          <h2>百层全流程曲线体检 · 41物种强度横评</h2>
        </div>
        <div class="bt-filter-row">
          <button data-bt-action="subtab" data-id="campaign" class="${this.subTab === "campaign" ? "active" : ""}">① 百层全流程体检</button>
          <button data-bt-action="subtab" data-id="benchmark" class="${this.subTab === "benchmark" ? "active" : ""}">② 41物种分职责边际榜</button>
          <button data-bt-action="subtab" data-id="meta" class="${this.subTab === "meta" ? "active" : ""}">③ 流派圆桌 & 自定义5v5</button>
        </div>
      </div>
      ${progressBar}
      ${
        this.subTab === "campaign"
          ? this.renderCampaignTab(draft, running)
          : this.subTab === "benchmark"
            ? this.renderBenchmarkTab(draft, running)
            : this.renderMetaTab(draft, running)
      }
    </section>`;
  }

  private renderCampaignTab(_draft: Config, running: boolean): string {
    const res = this.campaignResult;
    const renderHealthTag = (a: ArchetypeAggregate) => {
      if (a.archetype === "smart_princess") {
        return a.passRate >= 0.99
          ? '<span class="bt-pill ok">达标</span>'
          : '<span class="bt-pill err">主力卡关</span>';
      }
      if (a.archetype === "wasteful_princess" || a.archetype === "early_no_princess") {
        return a.passRate === 0
          ? '<span class="bt-pill ok">有效拦截</span>'
          : '<span class="bt-pill err">乱配可通</span>';
      }
      if (a.archetype === "optimal_no_princess") {
        return a.passRate > 0 && a.passRate <= 0.9
          ? '<span class="bt-pill ok">极限张力</span>'
          : a.passRate === 0
            ? '<span class="bt-pill warn">无公主过难</span>'
            : '<span class="bt-pill warn">无公主偏松</span>';
      }
      return a.passRate <= 0.6
        ? '<span class="bt-pill ok">受限</span>'
        : '<span class="bt-pill warn">单核偏强</span>';
    };

    const summaryTable = res
      ? `<div class="bt-box">
          <div class="bt-row-between">
            <h3>5 流派百层体检汇总（${res.seeds.length} 种子${res.aSummary ? " · 基线 A vs 草稿 B" : " · 当前草稿"}）</h3>
            <button data-bt-action="export-campaign">导出体检 JSON</button>
          </div>
          <div class="bt-table-wrap">
            <table class="bt-table">
              <thead><tr><th>流派</th><th>状态</th><th>通关率${res.aSummary ? " (A → B)" : ""}</th><th>层数 min/med/max</th><th>最低余血 med</th><th>阵亡 / 住宿 med</th><th>结余金币 med</th><th>止步分布</th></tr></thead>
              <tbody>
                ${res.bSummary
                  .map((b) => {
                    const a = res.aSummary?.find((x) => x.archetype === b.archetype);
                    const rateStr = a
                      ? `${Math.round(a.passRate * 100)}% → <b>${Math.round(b.passRate * 100)}%</b>`
                      : `<b>${b.passed}/${b.seeds} (${Math.round(b.passRate * 100)}%)</b>`;
                    const fails =
                      b.failDistribution.map((x) => `F${x.floor}×${x.count}`).join(", ") || "全通";
                    return `<tr><th>${esc(b.label)}</th><td>${renderHealthTag(b)}</td><td>${rateStr}</td><td>${b.clearedMin}/${b.clearedMedian}/${b.clearedMax}</td><td>${b.minWinHpMedian}% (最低 ${b.minWinHpMin}%)</td><td>${b.deathsMedian} / ${b.restsMedian}</td><td>◈ ${b.finalGoldMedian}</td><td>${esc(fails)}</td></tr>`;
                  })
                  .join("")}
              </tbody>
            </table>
          </div>
        </div>`
      : `<div class="bt-empty">点击「运行百层全流程体检」，后台 Worker 将模拟真实买装、养宠、升阶、退还药水与付费住宿的完整 100 层通关流程。</div>`;

    const chapterPanels = res
      ? res.bSummary
          .filter((s) => s.archetype === "smart_princess" || s.archetype === "optimal_no_princess")
          .map(
            (s) => `<div class="bt-two-col">
              <div class="bt-box">
                <h3>分章节曲线：${esc(s.label)}</h3>
                <div class="bt-table-wrap">
                  <table class="bt-table">
                    <thead><tr><th>章节</th><th>全通种子</th><th>均血</th><th>最险关</th><th>阵亡均值</th><th>住宿均值</th><th>章末金币</th></tr></thead>
                    <tbody>
                      ${s.chapters
                        .map(
                          (c) =>
                            `<tr><th>F${c.startFloor}-F${c.endFloor}</th><td>${c.clearedSeeds}/${c.totalSeeds}</td><td>${c.avgHpPct}%</td><td>${c.worstFloor ? `<button class="bt-link" data-bt-action="jump-floor" data-id="${c.worstFloor}">${c.worstHpPct}% (F${c.worstFloor})</button>` : "—"}</td><td>${c.avgDeaths}</td><td>${c.avgRests}</td><td>◈ ${c.avgEndGold}</td></tr>`,
                        )
                        .join("")}
                    </tbody>
                  </table>
                </div>
              </div>
              <div class="bt-box">
                <h3>高压波动榜 Top 12：${esc(s.label)}</h3>
                <div class="bt-table-wrap">
                  <table class="bt-table">
                    <thead><tr><th>层</th><th>败次/次</th><th>胜场均血</th><th>最低余血</th><th>阵亡合计</th><th>关卡</th></tr></thead>
                    <tbody>
                      ${s.toughFloors
                        .map(
                          (f) =>
                            `<tr class="${f.fails > 0 ? "bt-row-err" : ""}"><th><button class="bt-link" data-bt-action="jump-floor" data-id="${f.floor}">F${f.floor}${f.boss ? "◆" : ""}</button></th><td>${f.fails}/${f.attempts}</td><td>${f.avgHpPct}%</td><td>${f.minHpPct}%</td><td>${f.deaths}</td><td>${esc(f.title)}</td></tr>`,
                        )
                        .join("")}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>`,
          )
          .join("")
      : "";

    return `<div class="bt-box">
      <div class="bt-scale-form">
        <label class="wb-field"><span>随机种子数</span>
          <select data-bt-input="campaignSeedCount" ${running ? "disabled" : ""}>
            ${[1, 3, 5, 10]
              .map(
                (n) =>
                  `<option value="${n}" ${this.campaignSeedCount === n ? "selected" : ""}>${n} 个种子${n === 1 ? "（快速 ~30s）" : n === 3 ? "（均衡 ~90s）" : "（深度抽样）"}</option>`,
              )
              .join("")}
          </select>
        </label>
        <label class="wb-check"><input type="checkbox" data-bt-input="campaignCompareBaseline" ${this.campaignCompareBaseline ? "checked" : ""} ${running ? "disabled" : ""}>同时跑基线 A 做对照</label>
        <button class="primary" data-bt-action="run-campaign" ${running || !this.campaignArchetypes.size ? "disabled" : ""}>运行百层全流程体检</button>
        <button data-bt-action="cancel-worker" ${!running ? "disabled" : ""}>取消运行</button>
      </div>
      <div class="bt-check-row">
        ${ARCHETYPE_SPECS.map(
          (s) =>
            `<label class="wb-check"><input type="checkbox" data-bt-arch="${s.id}" ${this.campaignArchetypes.has(s.id) ? "checked" : ""} ${running ? "disabled" : ""}>${esc(s.label)}</label>`,
        ).join("")}
      </div>
    </div>
    ${summaryTable}
    ${chapterPanels}`;
  }

  private renderBenchmarkTab(_draft: Config, running: boolean): string {
    const res = this.benchResult;
    const baseMap = new Map(res?.baselineReport?.rows.map((r) => [r.id, r]) ?? []);
    const filtered = (res?.report.rows ?? [])
      .filter((r) => {
        if (this.benchRoleFilter !== "all" && r.roleBucket !== this.benchRoleFilter) return false;
        if (this.benchTierFilter === "all") return true;
        if (this.benchTierFilter === "anomaly") return r.verdict !== "正常";
        return r.tier === this.benchTierFilter;
      })
      .sort((a, b) => Number(b[this.benchSort]) - Number(a[this.benchSort]));

    const anomalies = res?.report.rows.filter((r) => r.verdict !== "正常") ?? [];

    return `<div class="bt-box">
      <div class="bt-scale-form">
        <label class="wb-field"><span>统一等级</span><input type="number" data-bt-input="benchLevel" min="1" max="50" value="${this.benchLevel}" ${running ? "disabled" : ""}></label>
        <label class="wb-field"><span>统一阶数</span>
          <select data-bt-input="benchRank" ${running ? "disabled" : ""}>
            ${[1, 2, 3, 4, 5].map((r) => `<option value="${r}" ${this.benchRank === r ? "selected" : ""}>${r} 阶</option>`).join("")}
          </select>
        </label>
        <label class="wb-check"><input type="checkbox" data-bt-input="benchCompareBaseline" ${this.benchCompareBaseline ? "checked" : ""} ${running ? "disabled" : ""}>对比基线评分差值</label>
        <button class="primary" data-bt-action="run-benchmark" ${running ? "disabled" : ""}>运行 41 物种分职责边际横评</button>
        <button data-bt-action="cancel-worker" ${!running ? "disabled" : ""}>取消</button>
        ${res ? `<button data-bt-action="export-benchmark">导出横评 JSON</button>` : ""}
      </div>
      <div class="bt-scale-presets">
        ${[
          [10, 2, "前期档 (Lv.10 · 2阶)"],
          [18, 3, "中期档 (Lv.18 · 3阶质变I)"],
          [25, 5, "终局档 (Lv.25 · 5阶质变II)"],
        ]
          .map(
            ([lv, rk, label]) =>
              `<button data-bt-action="bench-preset" data-id="${lv}:${rk}" ${running ? "disabled" : ""} class="${this.benchLevel === lv && this.benchRank === rk ? "active" : ""}">${label}</button>`,
          )
          .join("")}
      </div>
      <p class="wb-help">每只怪兽代入同品阶标准 5 人阵的对应职责位，在对称 AI 下与同阶标准阵、纯菜刀阵进行主客双边 5v5 对抗；仅在【同品阶 × 同职责桶（坦/辅/近/远）】内对比中位数，坦克与辅助按整队胜率、存活、余血与队友增幅评定，偏离 ≥1.25× 标「偏强」，≤0.78× 标「偏弱」。</p>
    </div>

    ${
      res
        ? `<div class="bt-box">
            <div class="bt-row-between">
              <h3>分职责边际横评（Lv.${res.report.level} · ${res.report.rank}阶 · 发现 ${anomalies.length} 只偏离均值怪兽）</h3>
              <div class="bt-filter-row">
                ${[
                  ["all", "全部品阶"],
                  ["anomaly", `仅异常 (${anomalies.length})`],
                  ["传说", "传说"],
                  ["精英", "精英"],
                  ["普通", "普通"],
                ]
                  .map(
                    ([k, l]) =>
                      `<button data-bt-action="bench-tier" data-id="${k}" class="${this.benchTierFilter === k ? "active" : ""}">${l}</button>`,
                  )
                  .join("")}
                ${[
                  ["all", "全部职责"],
                  ["tank", "前排坦克"],
                  ["support", "辅助控场"],
                  ["melee", "近战输出"],
                  ["ranged", "远程输出"],
                ]
                  .map(
                    ([k, l]) =>
                      `<button data-bt-action="bench-role" data-id="${k}" class="${this.benchRoleFilter === k ? "active" : ""}">${l}</button>`,
                  )
                  .join("")}
                <select data-bt-input="benchSort" aria-label="排序维度">
                  ${[
                    ["powerScore", "按综合评分↓"],
                    ["teamWinRate", "按整队胜率↓"],
                    ["teamHpPct", "按整队余血↓"],
                    ["tierRatio", "按同桶倍率↓"],
                    ["teamDps", "按个人DPS↓"],
                    ["teamHps", "按治疗HPS↓"],
                    ["teamShieldPs", "按护盾/秒↓"],
                    ["teamDodges", "按闪避/无敌躲↓"],
                    ["teamControls", "按控制次数↓"],
                  ]
                    .map(
                      ([k, l]) =>
                        `<option value="${k}" ${this.benchSort === k ? "selected" : ""}>${l}</option>`,
                    )
                    .join("")}
                </select>
              </div>
            </div>
            <div class="bt-table-wrap bt-floor-scroll">
              <table class="bt-table">
                <thead><tr><th>#</th><th>怪兽</th><th>品阶 · 职责桶</th><th>边际评分${res.baselineReport ? " (Δ)" : ""}</th><th>同桶倍率</th><th>判定</th><th>整队胜率</th><th>整队余血 / 存活</th><th>个人DPS</th><th>护盾 / 治疗</th><th>躲技能 / 控</th><th>均TTK</th></tr></thead>
                <tbody>
                  ${filtered
                    .map((r, i) => {
                      const base = baseMap.get(r.id);
                      const delta = base ? Number((r.powerScore - base.powerScore).toFixed(1)) : null;
                      const deltaStr =
                        delta !== null
                          ? ` <small class="${delta > 0 ? "bt-up" : delta < 0 ? "bt-down" : ""}">(${delta > 0 ? "+" : ""}${delta})</small>`
                          : "";
                      const pillClass =
                        r.verdict === "偏强" ? "err" : r.verdict === "偏弱" ? "warn" : "ok";
                      return `<tr><td>${i + 1}</td><th><button class="bt-link" data-bt-action="jump-char" data-id="${esc(r.id)}">${esc(r.name)}</button></th><td>${esc(r.tier)} · ${BUCKET_LABELS[r.roleBucket]}</td><td><b>${r.powerScore}</b>${deltaStr}</td><td>${r.tierRatio}× <small>(中位${r.tierMedianScore})</small></td><td><span class="bt-pill ${pillClass}">${r.verdict}</span></td><td><b>${Math.round(r.teamWinRate * 100)}%</b> <small>(${r.duelWins}/${r.duelTotal})</small></td><td>${r.teamHpPct}% / ${r.teamAlive}人</td><td>${r.teamDps}</td><td>${r.teamShieldPs} / ${r.teamHps}</td><td>${r.teamDodges} / ${r.teamControls}</td><td>${r.avgSeconds}s</td></tr>`;
                    })
                    .join("")}
                </tbody>
              </table>
            </div>
          </div>`
        : `<div class="bt-empty">选择等级与阶数档位后点击「运行 41 物种分职责边际横评」，在同品阶同职责下精准识别偏强/偏弱怪兽。</div>`
    }`;
  }

  private renderMetaTab(draft: Config, running: boolean): string {
    const mRes = this.metaResult;
    const cRes = this.customResult;
    const poolKeys: MetaPoolKey[] = ["normal", "elite", "legendary", "mixed_ne", "mixed_all"];
    const rosterOptions = [
      { id: "hero", label: "主角 (hero · 人类)" },
      { id: "princess", label: "公主 (princess · 人类)" },
      ...draft.Species.map((s) => ({
        id: s.Id,
        label: `${s.Name} (${draft.Rules.Species[s.Id]?.Tier ?? "普通"} · ${draft.Rules.Profiles[s.Id]?.Role ?? "melee"})`,
      })),
    ];

    const renderTeamOptions = (selected: string) =>
      rosterOptions
        .map(
          (o) =>
            `<option value="${esc(o.id)}" ${o.id === selected ? "selected" : ""}>${esc(o.label)}</option>`,
        )
        .join("");

    const matrixHtml = mRes
      ? `<div class="bt-box">
          <div class="bt-row-between">
            <h3>${esc(mRes.title)} · 圆桌胜率矩阵（Lv.${mRes.level} · ${mRes.rank}阶 · 每对阵 ${mRes.seeds.length * 2} 局主客双边）</h3>
            <div class="bt-filter-row">
              <span class="bt-pill ${mRes.verdicts.cleaverControlled ? "ok" : "err"}">${mRes.verdicts.cleaverControlled ? "✓ 菜刀受控" : "✗ 菜刀偏强"} (最高 ${Math.round(mRes.cleaverMaxWinRate * 100)}%)</span>
              <span class="bt-pill ${mRes.verdicts.noDominantRational ? "ok" : "warn"}">${mRes.verdicts.noDominantRational ? "✓ 无唯一霸主" : "! 存在通吃阵"} (最高均胜 ${Math.round(mRes.rationalMaxAvgWinRate * 100)}%)</span>
              <span class="bt-pill ${mRes.verdicts.ttkHealthy ? "ok" : "warn"}">均 TTK ${mRes.avgTtk}s</span>
              <button data-bt-action="export-meta">导出矩阵 JSON</button>
            </div>
          </div>
          <div class="bt-table-wrap">
            <table class="bt-table bt-matrix-table">
              <thead><tr><th>行队 vs 列队</th>${mRes.squads.map((s) => `<th>${esc(s.label)}</th>`).join("")}<th>打菜刀</th><th>合理内均胜</th><th>均TTK</th></tr></thead>
              <tbody>
                ${mRes.squads
                  .map(
                    (rowSq, i) => `<tr>
                      <th>${esc(rowSq.label)}<br><small class="bt-muted">${esc(rowSq.members.join(", "))}</small></th>
                      ${mRes.matrix[i]!
                        .map((cell, j) => {
                          if (i === j) return `<td class="bt-mat-diag">—</td>`;
                          const pct = Math.round(cell.winRate * 100);
                          const cls =
                            pct >= 62 ? "bt-mat-win" : pct <= 38 ? "bt-mat-loss" : "bt-mat-even";
                          return `<td class="${cls}"><b>${pct}%</b><br><small>${cell.aWins}/${cell.totalGames} · ${cell.avgSeconds}s</small></td>`;
                        })
                        .join("")}
                      <td><b>${rowSq.vsCleaverWinRate === null ? "—" : `${Math.round(rowSq.vsCleaverWinRate * 100)}%`}</b></td>
                      <td>${Math.round(rowSq.vsRationalWinRate * 100)}%</td>
                      <td>${rowSq.avgSeconds}s</td>
                    </tr>`,
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        </div>`
      : "";

    const customHtml = cRes
      ? `<div class="bt-box">
          <div class="bt-row-between">
            <h3>对称对抗结果（Lv.${cRes.level} · ${cRes.rank}阶 · 共 ${cRes.totalGames} 局主客双边）</h3>
            <div class="bt-filter-row">
              <span class="bt-pill ${cRes.aWinRate >= 0.6 ? "ok" : cRes.aWinRate <= 0.4 ? "err" : "neutral"}">A 队双边综合胜率 ${Math.round(cRes.aWinRate * 100)}% (${cRes.aWins}/${cRes.totalGames})</span>
              <span class="bt-pill neutral">主场(左) ${cRes.homeWins}/${cRes.seeds.length} · 客场(右) ${cRes.awayWins}/${cRes.seeds.length}</span>
              <span class="bt-pill neutral">均耗时 ${cRes.avgSeconds}s</span>
            </div>
          </div>
          <div class="bt-two-col">
            <div>
              <h4>A 队明细（均余血 ${cRes.aAvgHpPct}% · 均存活 ${cRes.aAvgAlive}/${cRes.teamA.length}）</h4>
              <div class="bt-table-wrap">
                <table class="bt-table">
                  <thead><tr><th>成员</th><th>伤害</th><th>治疗</th><th>护盾</th><th>闪避/无敌</th><th>控制</th><th>存活率</th></tr></thead>
                  <tbody>${cRes.aUnits.map((u) => `<tr><th>${esc(u.name)}</th><td>${u.damage}</td><td>${u.healing}</td><td>${u.absorbed}</td><td>${u.dodges}</td><td>${u.controls}</td><td>${Math.round(u.surviveRate * 100)}%</td></tr>`).join("")}</tbody>
                </table>
              </div>
            </div>
            <div>
              <h4>B 队明细（均余血 ${cRes.bAvgHpPct}% · 均存活 ${cRes.bAvgAlive}/${cRes.teamB.length}）</h4>
              <div class="bt-table-wrap">
                <table class="bt-table">
                  <thead><tr><th>成员</th><th>伤害</th><th>治疗</th><th>护盾</th><th>闪避/无敌</th><th>控制</th><th>存活率</th></tr></thead>
                  <tbody>${cRes.bUnits.map((u) => `<tr><th>${esc(u.name)}</th><td>${u.damage}</td><td>${u.healing}</td><td>${u.absorbed}</td><td>${u.dodges}</td><td>${u.controls}</td><td>${Math.round(u.surviveRate * 100)}%</td></tr>`).join("")}</tbody>
                </table>
              </div>
            </div>
          </div>
        </div>`
      : "";

    return `<div class="bt-box">
      <h3>① 品阶流派圆桌对抗矩阵（主客双边对称 AI）</h3>
      <div class="bt-scale-presets">
        ${poolKeys
          .map(
            (k) =>
              `<button data-bt-action="meta-pool" data-id="${k}" ${running ? "disabled" : ""} class="${this.metaPool === k ? "active" : ""}">${esc(PRESET_META_POOLS[k].title)}</button>`,
          )
          .join("")}
      </div>
      <div class="bt-scale-form">
        <label class="wb-field"><span>等级</span><input type="number" data-bt-input="metaLevel" min="1" max="50" value="${this.metaLevel}" ${running ? "disabled" : ""}></label>
        <label class="wb-field"><span>阶数</span><select data-bt-input="metaRank" ${running ? "disabled" : ""}>${[1, 2, 3, 4, 5].map((r) => `<option value="${r}" ${this.metaRank === r ? "selected" : ""}>${r} 阶</option>`).join("")}</select></label>
        <label class="wb-field"><span>种子数(×2主客)</span><select data-bt-input="metaSeeds" ${running ? "disabled" : ""}>${[2, 3, 5, 8].map((n) => `<option value="${n}" ${this.metaSeeds === n ? "selected" : ""}>${n} 种子 (${n * 2} 局)</option>`).join("")}</select></label>
        <button data-bt-action="meta-preset" data-id="10:2" ${running ? "disabled" : ""}>Lv.10 R2</button>
        <button data-bt-action="meta-preset" data-id="18:3" ${running ? "disabled" : ""}>Lv.18 R3</button>
        <button data-bt-action="meta-preset" data-id="25:5" ${running ? "disabled" : ""}>Lv.25 R5</button>
        <button class="primary" data-bt-action="run-meta" ${running ? "disabled" : ""}>运行流派圆桌矩阵</button>
        <button data-bt-action="cancel-worker" ${!running ? "disabled" : ""}>取消</button>
      </div>
    </div>
    ${matrixHtml}

    <div class="bt-box">
      <div class="bt-row-between">
        <h3>② 自定义两支 5 人队 · 主客双边对称对抗</h3>
        <div class="bt-filter-row">
          <button data-bt-action="custom-load" data-id="normal" ${running ? "disabled" : ""}>载入普通(均衡 vs 菜刀)</button>
          <button data-bt-action="custom-load" data-id="elite" ${running ? "disabled" : ""}>载入精英(切后 vs 冰毒控)</button>
          <button data-bt-action="custom-load" data-id="mixed" ${running ? "disabled" : ""}>载入混编(法老萨满 vs 5传说菜刀)</button>
          <button data-bt-action="custom-swap" ${running ? "disabled" : ""}>⇄ 互换 A/B</button>
        </div>
      </div>
      <div class="bt-two-col">
        <div>
          <h4>A 队（5 名角色）</h4>
          <div class="bt-custom-slots">
            ${this.customTeamA
              .map(
                (id, idx) =>
                  `<select data-bt-team="A:${idx}" aria-label="A队位置${idx + 1}" ${running ? "disabled" : ""}>${renderTeamOptions(id)}</select>`,
              )
              .join("")}
          </div>
        </div>
        <div>
          <h4>B 队（5 名角色）</h4>
          <div class="bt-custom-slots">
            ${this.customTeamB
              .map(
                (id, idx) =>
                  `<select data-bt-team="B:${idx}" aria-label="B队位置${idx + 1}" ${running ? "disabled" : ""}>${renderTeamOptions(id)}</select>`,
              )
              .join("")}
          </div>
        </div>
      </div>
      <div class="bt-scale-form" style="margin-top:10px">
        <label class="wb-field"><span>等级</span><input type="number" data-bt-input="customLevel" min="1" max="50" value="${this.customLevel}" ${running ? "disabled" : ""}></label>
        <label class="wb-field"><span>阶数</span><select data-bt-input="customRank" ${running ? "disabled" : ""}>${[1, 2, 3, 4, 5].map((r) => `<option value="${r}" ${this.customRank === r ? "selected" : ""}>${r} 阶</option>`).join("")}</select></label>
        <label class="wb-field"><span>种子数(×2主客)</span><select data-bt-input="customSeeds" ${running ? "disabled" : ""}>${[3, 5, 10].map((n) => `<option value="${n}" ${this.customSeeds === n ? "selected" : ""}>${n} 种子 (${n * 2} 局)</option>`).join("")}</select></label>
        <button class="primary" data-bt-action="run-custom" ${running ? "disabled" : ""}>运行主客双边对称 5v5</button>
      </div>
    </div>
    ${customHtml}`;
  }

  // ============================================================
  // 3. Diff vs Baseline Tab (Item B)
  // ============================================================
  renderDiff(draft: Config): string {
    const all = this.computeDiff(draft);
    const filtered = all.filter(
      (e) => this.diffCategory === "all" || e.category === this.diffCategory,
    );
    const catNames: Record<DiffEntry["category"], string> = {
      character: "角色",
      floor: "关卡",
      skill: "技能",
      effect: "效果",
      economy: "经济",
    };

    return `<section class="bt-panel">
      <div class="bt-head">
        <div>
          <p class="eyebrow">DRAFT DIFF VS BASELINE</p>
          <h2>当前草稿改动清单（共 ${all.length} 项相对基线变更）</h2>
        </div>
        <div class="bt-filter-row">
          <button data-bt-action="copy-diff" ${!all.length ? "disabled" : ""}>复制 Markdown 摘要</button>
          <button data-bt-action="export-diff" ${!all.length ? "disabled" : ""}>导出 Diff JSON</button>
        </div>
      </div>

      <div class="bt-box">
        <div class="bt-filter-row" style="margin-bottom:10px">
          ${(["all", "character", "floor", "skill", "effect", "economy"] as const)
            .map((cat) => {
              const count =
                cat === "all" ? all.length : all.filter((x) => x.category === cat).length;
              const label = cat === "all" ? "全部" : catNames[cat];
              return `<button data-bt-action="diff-cat" data-id="${cat}" class="${this.diffCategory === cat ? "active" : ""}">${label} (${count})</button>`;
            })
            .join("")}
        </div>
        ${
          filtered.length
            ? `<div class="bt-table-wrap bt-floor-scroll">
                <table class="bt-table">
                  <thead><tr><th>类别</th><th>对象</th><th>字段</th><th>基线原值</th><th>当前草稿</th><th>操作</th></tr></thead>
                  <tbody>
                    ${filtered
                      .map((e, idx) => {
                        const jumpBtn =
                          e.category === "character"
                            ? `<button class="bt-link" data-bt-action="jump-char" data-id="${esc(e.entityId)}">前往</button>`
                            : e.category === "floor"
                              ? `<button class="bt-link" data-bt-action="jump-floor" data-id="${esc(e.entityId)}">前往</button>`
                              : e.category === "skill"
                                ? `<button class="bt-link" data-bt-action="jump-skill" data-id="${esc(e.entityId)}">前往</button>`
                                : "";
                        const revertBtn =
                          e.kind === "changed"
                            ? `<button data-bt-action="revert-diff" data-id="${idx}">撤销此项</button>`
                            : "";
                        return `<tr><td><span class="bt-pill neutral">${catNames[e.category]}</span></td><th>${esc(e.entityLabel)}</th><td>${esc(e.fieldLabel)}</td><td class="bt-val-before">${esc(formatDiffValue(e.before))}</td><td class="bt-val-after"><b>${esc(formatDiffValue(e.after))}</b></td><td class="bt-actions-cell">${jumpBtn} ${revertBtn}</td></tr>`;
                      })
                      .join("")}
                  </tbody>
                </table>
              </div>`
            : `<div class="bt-empty">${all.length ? "该分类下无数值改动。" : "当前草稿与仓库基线完全一致，没有任何改动。"}</div>`
        }
      </div>
    </section>`;
  }

  // ============================================================
  // Input & Action Handlers
  // ============================================================
  handleInput(el: HTMLInputElement | HTMLSelectElement) {
    if (el.dataset.btInput) {
      const key = el.dataset.btInput;
      if (key === "scaleStart") this.scaleStart = Math.max(1, Math.min(100, Number(el.value) || 1));
      if (key === "scaleEnd") this.scaleEnd = Math.max(1, Math.min(100, Number(el.value) || 100));
      if (key === "scaleScope") this.scaleScope = el.value as typeof this.scaleScope;
      if (key === "scaleHp") this.scaleHp = Number(el.value) || 1;
      if (key === "scaleAtk") this.scaleAtk = Number(el.value) || 1;
      if (key === "scaleDef") this.scaleDef = Number(el.value) || 1;
      if (key === "scaleGold") this.scaleGold = Number(el.value) || 1;
      if (key === "campaignSeedCount") this.campaignSeedCount = Number(el.value) || 1;
      if (key === "campaignCompareBaseline" && el instanceof HTMLInputElement)
        this.campaignCompareBaseline = el.checked;
      if (key === "benchLevel") this.benchLevel = Math.max(1, Math.min(50, Number(el.value) || 25));
      if (key === "benchRank") this.benchRank = Math.max(1, Math.min(5, Number(el.value) || 5));
      if (key === "benchCompareBaseline" && el instanceof HTMLInputElement)
        this.benchCompareBaseline = el.checked;
      if (key === "benchSort") {
        this.benchSort = el.value as BenchSort;
        this.changed();
      }
      if (key === "metaLevel") this.metaLevel = Math.max(1, Math.min(50, Number(el.value) || 25));
      if (key === "metaRank") this.metaRank = Math.max(1, Math.min(5, Number(el.value) || 5));
      if (key === "metaSeeds") this.metaSeeds = Math.max(1, Math.min(10, Number(el.value) || 5));
      if (key === "customLevel") this.customLevel = Math.max(1, Math.min(50, Number(el.value) || 25));
      if (key === "customRank") this.customRank = Math.max(1, Math.min(5, Number(el.value) || 5));
      if (key === "customSeeds") this.customSeeds = Math.max(1, Math.min(10, Number(el.value) || 5));
      return;
    }
    if (el.dataset.btTeam) {
      const [side, idxStr] = el.dataset.btTeam.split(":");
      const idx = Number(idxStr);
      if (side === "A" && idx >= 0 && idx < this.customTeamA.length) {
        this.customTeamA[idx] = el.value;
      } else if (side === "B" && idx >= 0 && idx < this.customTeamB.length) {
        this.customTeamB[idx] = el.value;
      }
      return;
    }
    if (el.dataset.btArch && el instanceof HTMLInputElement) {
      const arch = el.dataset.btArch as Archetype;
      if (el.checked) this.campaignArchetypes.add(arch);
      else this.campaignArchetypes.delete(arch);
      this.changed();
      return;
    }
    if (el.dataset.btEcon) {
      const field = el.dataset.btEcon;
      const val = Math.round(Number(el.value));
      if (!Number.isFinite(val)) return;
      this.onMutateSource((src) => {
        setPath(src, ["Economy", field], val);
      }, `已更新经济参数 ${field} = ${val}`);
      return;
    }
    if (el.dataset.btOffer) {
      const [idxStr, field] = el.dataset.btOffer.split(":");
      const idx = Number(idxStr);
      const val = Math.round(Number(el.value));
      if (!Number.isInteger(idx) || !Number.isFinite(val)) return;
      this.onMutateSource((src) => {
        setPath(src, ["Economy", "Offers", idx, field!], val);
      }, `已更新商店商品 #${idx + 1} ${field} = ${val}`);
    }
  }

  handleAction(action: string, id: string | undefined, draft: Config) {
    if (action === "ov-ch") {
      this.overviewChapter = Number(id) || 0;
      this.changed();
      return;
    }
    if (action === "ov-boss") {
      this.overviewBossOnly = !this.overviewBossOnly;
      this.changed();
      return;
    }
    if (action === "scale-preset" && id) {
      const [s, e] = id.split(":").map(Number);
      this.scaleStart = s || 1;
      this.scaleEnd = e || 100;
      this.changed();
      return;
    }
    if (action === "apply-scale") {
      if (
        this.scaleHp === 1 &&
        this.scaleAtk === 1 &&
        this.scaleDef === 1 &&
        this.scaleGold === 1
      ) {
        this.notify("生命/攻击/防御/金币系数均为 1，未产生改动");
        return;
      }
      const lo = Math.min(this.scaleStart, this.scaleEnd);
      const hi = Math.max(this.scaleStart, this.scaleEnd);
      const clampScale = (v: number) => Math.max(0.05, Math.min(30, Number(v.toFixed(2))));
      this.onMutateSource((src) => {
        const floors = (src.Floors as { Number: number; Encounter: string }[]) ?? [];
        const encs = (src.Encounters as Config["Encounters"]) ?? [];
        let touched = 0;
        for (const f of floors) {
          if (f.Number < lo || f.Number > hi) continue;
          const enc = encs.find((e) => e.Id === f.Encounter);
          if (!enc) continue;
          if (this.scaleScope === "boss" && !enc.Boss) continue;
          if (this.scaleScope === "normal" && enc.Boss) continue;
          touched++;
          if (this.scaleGold !== 1) {
            enc.Gold = Math.max(1, Math.min(10000, Math.round(enc.Gold * this.scaleGold)));
          }
          for (const g of enc.Enemies) {
            if (this.scaleHp !== 1) g.Health = clampScale(g.Health * this.scaleHp);
            if (this.scaleAtk !== 1) g.AttackScale = clampScale(g.AttackScale * this.scaleAtk);
            if (this.scaleDef !== 1) g.DefenseScale = clampScale(g.DefenseScale * this.scaleDef);
          }
        }
        return `已批量缩放 F${lo}–F${hi}（共 ${touched} 关），可前往「改动」核对或撤销`;
      });
      this.scaleHp = 1;
      this.scaleAtk = 1;
      this.scaleDef = 1;
      this.scaleGold = 1;
      this.changed();
      return;
    }
    if (action === "export-overview") {
      this.download(inspectTrialEconomy(draft), "tower100-overview-economy.json");
      return;
    }
    if (action === "subtab" && (id === "campaign" || id === "benchmark" || id === "meta")) {
      this.subTab = id;
      this.changed();
      return;
    }
    if (action === "bench-role" && id) {
      this.benchRoleFilter = id as typeof this.benchRoleFilter;
      this.changed();
      return;
    }
    if (action === "meta-pool" && id && Object.hasOwn(PRESET_META_POOLS, id)) {
      this.metaPool = id as MetaPoolKey;
      this.changed();
      return;
    }
    if (action === "meta-preset" && id) {
      const [lv, rk] = id.split(":").map(Number);
      this.metaLevel = lv || 25;
      this.metaRank = rk || 5;
      this.changed();
      return;
    }
    if (action === "run-meta") {
      this.startMetaMatrixWorker(draft);
      return;
    }
    if (action === "export-meta" && this.metaResult) {
      this.download(this.metaResult, `tower100-meta-${this.metaPool}-lv${this.metaLevel}-r${this.metaRank}.json`);
      return;
    }
    if (action === "custom-load" && id) {
      if (id === "normal") {
        this.customTeamA = [...PRESET_META_POOLS.normal.squads[0]!.members];
        this.customTeamB = [...PRESET_META_POOLS.normal.squads[4]!.members];
      } else if (id === "elite") {
        this.customTeamA = [...PRESET_META_POOLS.elite.squads[2]!.members];
        this.customTeamB = [...PRESET_META_POOLS.elite.squads[1]!.members];
      } else {
        this.customTeamA = [...PRESET_META_POOLS.mixed_all.squads[0]!.members];
        this.customTeamB = [...PRESET_META_POOLS.mixed_all.squads[4]!.members];
      }
      this.changed();
      return;
    }
    if (action === "custom-swap") {
      const tmp = this.customTeamA;
      this.customTeamA = this.customTeamB;
      this.customTeamB = tmp;
      this.changed();
      return;
    }
    if (action === "run-custom") {
      this.startCustomMatchupWorker(draft);
      return;
    }
    if (action === "cancel-worker") {
      this.cancel();
      return;
    }
    if (action === "run-campaign") {
      this.startCampaignWorker(draft);
      return;
    }
    if (action === "export-campaign" && this.campaignResult) {
      this.download(this.campaignResult, "tower100-campaign-audit.json");
      return;
    }
    if (action === "bench-preset" && id) {
      const [lv, rk] = id.split(":").map(Number);
      this.benchLevel = lv || 25;
      this.benchRank = rk || 5;
      this.changed();
      return;
    }
    if (action === "bench-tier" && id) {
      this.benchTierFilter = id;
      this.changed();
      return;
    }
    if (action === "run-benchmark") {
      this.startBenchmarkWorker(draft);
      return;
    }
    if (action === "export-benchmark" && this.benchResult) {
      this.download(this.benchResult, `tower100-species-benchmark-lv${this.benchLevel}-r${this.benchRank}.json`);
      return;
    }
    if (action === "diff-cat" && id) {
      this.diffCategory = id as typeof this.diffCategory;
      this.changed();
      return;
    }
    if (action === "copy-diff") {
      const md = formatDiffMarkdown(this.computeDiff(draft));
      void navigator.clipboard?.writeText(md).then(
        () => this.notify("已复制 Markdown 改动清单到剪贴板"),
        () => this.download({ markdown: md }, "tower100-diff.json"),
      );
      return;
    }
    if (action === "export-diff") {
      const entries = this.computeDiff(draft);
      this.download({ count: entries.length, entries, markdown: formatDiffMarkdown(entries) }, "tower100-diff.json");
      return;
    }
    if (action === "revert-diff" && id !== undefined) {
      const entries = this.computeDiff(draft).filter(
        (e) => this.diffCategory === "all" || e.category === this.diffCategory,
      );
      const target = entries[Number(id)];
      if (!target || target.kind !== "changed") return;
      this.onMutateSource((src) => {
        if (target.before === undefined) {
          const parentPath = target.path.slice(0, -1);
          const lastKey = target.path[target.path.length - 1]!;
          let cur: unknown = src;
          for (const k of parentPath) {
            if (cur && typeof cur === "object") cur = (cur as Record<string | number, unknown>)[k];
          }
          if (cur && typeof cur === "object") {
            delete (cur as Record<string | number, unknown>)[lastKey];
          }
        } else {
          setPath(src, target.path, clone(target.before));
        }
      }, `已撤销「${target.entityLabel} · ${target.fieldLabel}」的修改`);
      return;
    }
    if (action === "jump-floor" && id) {
      this.onJumpFloor(Number(id));
      return;
    }
    if (action === "jump-char" && id) {
      this.onJumpCharacter(id);
      return;
    }
    if (action === "jump-skill" && id) {
      this.onJumpSkill(id);
    }
  }

  private startCampaignWorker(draft: Config) {
    if (this.worker) return;
    let checkedDraft: Config;
    try {
      checkedDraft = validateConfig(draft, { allowUnknownEnemySpecies: false });
    } catch (e) {
      this.notify(e instanceof Error ? `当前草稿校验未通过：${e.message}` : "草稿校验未通过");
      return;
    }
    const seeds = buildSeedList(this.campaignSeedCount);
    const archetypes = [...this.campaignArchetypes];
    const worker = new Worker(new URL("./audit-worker.ts", import.meta.url), {
      type: "module",
    });
    this.worker = worker;
    this.progress = { done: 0, total: seeds.length * archetypes.length * (this.campaignCompareBaseline ? 2 : 1), label: "正在启动百层全流程体检…" };
    worker.onmessage = (ev: MessageEvent) => {
      if (ev.data.type === "progress") {
        this.progress = { done: ev.data.done, total: ev.data.total, label: ev.data.label };
        this.changed();
        return;
      }
      if (ev.data.type === "campaign-complete") {
        this.campaignResult = {
          seeds,
          aSummary: ev.data.aSummary,
          bSummary: ev.data.bSummary,
          aResults: ev.data.aResults,
          bResults: ev.data.bResults,
          bHash: "",
        };
        worker.terminate();
        this.worker = null;
        this.notify("百层全流程体检已完成");
        this.changed();
        return;
      }
      if (ev.data.type === "error") {
        worker.terminate();
        this.worker = null;
        this.notify(`体检失败：${ev.data.message}`);
        this.changed();
      }
    };
    worker.onerror = () => {
      worker.terminate();
      this.worker = null;
      this.notify("后台体检 Worker 异常终止");
      this.changed();
    };
    worker.postMessage({
      kind: "campaign",
      aConfig: this.campaignCompareBaseline ? clone(this.baseline) : undefined,
      bConfig: clone(checkedDraft),
      seeds,
      archetypes,
    });
    this.changed();
  }

  private startBenchmarkWorker(draft: Config) {
    if (this.worker) return;
    let checkedDraft: Config;
    try {
      checkedDraft = validateConfig(draft, { allowUnknownEnemySpecies: true });
    } catch (e) {
      this.notify(e instanceof Error ? `草稿校验未通过：${e.message}` : "草稿校验未通过");
      return;
    }
    const worker = new Worker(new URL("./audit-worker.ts", import.meta.url), {
      type: "module",
    });
    this.worker = worker;
    this.progress = {
      done: 0,
      total: checkedDraft.Species.length * (this.benchCompareBaseline ? 2 : 1),
      label: "正在运行 41 物种强度横评…",
    };
    worker.onmessage = (ev: MessageEvent) => {
      if (ev.data.type === "progress") {
        this.progress = { done: ev.data.done, total: ev.data.total, label: ev.data.label };
        this.changed();
        return;
      }
      if (ev.data.type === "benchmark-complete") {
        this.benchResult = {
          report: ev.data.report,
          baselineReport: ev.data.baselineReport,
        };
        worker.terminate();
        this.worker = null;
        this.notify("41 物种同级同阶强度横评已完成");
        this.changed();
        return;
      }
      if (ev.data.type === "error") {
        worker.terminate();
        this.worker = null;
        this.notify(`横评失败：${ev.data.message}`);
        this.changed();
      }
    };
    worker.onerror = () => {
      worker.terminate();
      this.worker = null;
      this.notify("后台横评 Worker 异常终止");
      this.changed();
    };
    worker.postMessage({
      kind: "benchmark",
      config: clone(checkedDraft),
      baselineConfig: this.benchCompareBaseline ? clone(this.baseline) : undefined,
      level: this.benchLevel,
      rank: this.benchRank,
      seed: 2463534242,
    });
    this.changed();
  }

  private startMetaMatrixWorker(draft: Config) {
    if (this.worker) return;
    let checkedDraft: Config;
    try {
      checkedDraft = validateConfig(draft, { allowUnknownEnemySpecies: true });
    } catch (e) {
      this.notify(e instanceof Error ? `草稿校验未通过：${e.message}` : "草稿校验未通过");
      return;
    }
    const worker = new Worker(new URL("./audit-worker.ts", import.meta.url), { type: "module" });
    this.worker = worker;
    const n = PRESET_META_POOLS[this.metaPool].squads.length;
    this.progress = { done: 0, total: (n * (n - 1)) / 2, label: "正在运行流派圆桌对抗矩阵…" };
    worker.onmessage = (ev: MessageEvent) => {
      if (ev.data.type === "progress") {
        this.progress = { done: ev.data.done, total: ev.data.total, label: ev.data.label };
        this.changed();
        return;
      }
      if (ev.data.type === "meta-complete") {
        this.metaResult = ev.data.report;
        worker.terminate();
        this.worker = null;
        this.notify("品阶流派圆桌矩阵已完成");
        this.changed();
        return;
      }
      if (ev.data.type === "error") {
        worker.terminate();
        this.worker = null;
        this.notify(`矩阵运行失败：${ev.data.message}`);
        this.changed();
      }
    };
    worker.onerror = () => {
      worker.terminate();
      this.worker = null;
      this.notify("后台矩阵 Worker 异常终止");
      this.changed();
    };
    worker.postMessage({
      kind: "meta-matrix",
      config: clone(checkedDraft),
      pool: this.metaPool,
      level: this.metaLevel,
      rank: this.metaRank,
      seedCount: this.metaSeeds,
    });
    this.changed();
  }

  private startCustomMatchupWorker(draft: Config) {
    if (this.worker) return;
    let checkedDraft: Config;
    try {
      checkedDraft = validateConfig(draft, { allowUnknownEnemySpecies: true });
    } catch (e) {
      this.notify(e instanceof Error ? `草稿校验未通过：${e.message}` : "草稿校验未通过");
      return;
    }
    const worker = new Worker(new URL("./audit-worker.ts", import.meta.url), { type: "module" });
    this.worker = worker;
    this.progress = { done: 0, total: 1, label: "正在运行自定义 5v5 对称对抗…" };
    worker.onmessage = (ev: MessageEvent) => {
      if (ev.data.type === "progress") {
        this.progress = { done: ev.data.done, total: ev.data.total, label: ev.data.label };
        this.changed();
        return;
      }
      if (ev.data.type === "custom-complete") {
        this.customResult = ev.data.report;
        worker.terminate();
        this.worker = null;
        this.notify("自定义 5v5 主客双边对抗已完成");
        this.changed();
        return;
      }
      if (ev.data.type === "error") {
        worker.terminate();
        this.worker = null;
        this.notify(`自定义对抗失败：${ev.data.message}`);
        this.changed();
      }
    };
    worker.onerror = () => {
      worker.terminate();
      this.worker = null;
      this.notify("后台 5v5 Worker 异常终止");
      this.changed();
    };
    worker.postMessage({
      kind: "custom-matchup",
      config: clone(checkedDraft),
      teamA: [...this.customTeamA],
      teamB: [...this.customTeamB],
      level: this.customLevel,
      rank: this.customRank,
      seedCount: this.customSeeds,
    });
    this.changed();
  }
}

export type { SpeciesBenchmarkRow };
