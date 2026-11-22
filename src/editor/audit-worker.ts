import {
  ARCHETYPE_SPECS,
  runArchetype,
  runSpeciesBenchmark,
  summarizeMultiSeed,
  type Archetype,
  type SingleSeedAudit,
} from "../core/audit";
import type { Config } from "../core/config";

type WorkerRequest =
  | {
      kind: "campaign";
      aConfig?: Config;
      bConfig: Config;
      seeds: number[];
      archetypes: Archetype[];
    }
  | {
      kind: "benchmark";
      config: Config;
      baselineConfig?: Config;
      level: number;
      rank: number;
      seed: number;
    };

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    if (req.kind === "campaign") {
      const specs = ARCHETYPE_SPECS.filter((s) => req.archetypes.includes(s.id));
      const variants: ("a" | "b")[] = req.aConfig ? ["a", "b"] : ["b"];
      const total = variants.length * req.seeds.length * specs.length;
      let done = 0;

      const runVariant = (cfg: Config, tag: string): SingleSeedAudit[] => {
        const out: SingleSeedAudit[] = [];
        for (const s of req.seeds) {
          const runs = [];
          for (const spec of specs) {
            self.postMessage({
              type: "progress",
              done,
              total,
              label: `${tag} · 种子 ${s} · ${spec.label}`,
            });
            runs.push(runArchetype(cfg, spec.id, spec.label, s));
            done++;
            self.postMessage({
              type: "progress",
              done,
              total,
              label: `${tag} · 种子 ${s} · ${spec.label} 完成`,
            });
          }
          out.push({ seed: s, runs });
        }
        return out;
      };

      const aResults = req.aConfig ? runVariant(req.aConfig, "A(基线)") : null;
      const bResults = runVariant(req.bConfig, "B(草稿)");
      self.postMessage({
        type: "campaign-complete",
        aResults,
        bResults,
        aSummary: aResults ? summarizeMultiSeed(aResults, req.archetypes) : null,
        bSummary: summarizeMultiSeed(bResults, req.archetypes),
      });
      return;
    }

    if (req.kind === "benchmark") {
      const totalSteps = req.baselineConfig
        ? req.config.Species.length * 2
        : req.config.Species.length;
      const report = runSpeciesBenchmark(req.config, {
        level: req.level,
        rank: req.rank,
        seed: req.seed,
        onProgress: (done, _total, id) => {
          self.postMessage({
            type: "progress",
            done,
            total: totalSteps,
            label: `草稿横评 (${done}/${req.config.Species.length}) · ${id}`,
          });
        },
      });
      const baselineReport = req.baselineConfig
        ? runSpeciesBenchmark(req.baselineConfig, {
            level: req.level,
            rank: req.rank,
            seed: req.seed,
            onProgress: (done, _total, id) => {
              self.postMessage({
                type: "progress",
                done: req.config.Species.length + done,
                total: totalSteps,
                label: `基线对照 (${done}/${req.baselineConfig!.Species.length}) · ${id}`,
              });
            },
          })
        : null;
      self.postMessage({
        type: "benchmark-complete",
        report,
        baselineReport,
      });
    }
  } catch (err) {
    self.postMessage({
      type: "error",
      message: err instanceof Error ? err.message : "后台分析执行失败",
    });
  }
};
