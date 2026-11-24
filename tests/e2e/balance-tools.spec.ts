import { test, expect } from "@playwright/test";
import { artifactDirectory } from "../../scripts/artifacts";

const artifacts = artifactDirectory();

test("工作台数值验证三件套：百层总览批量缩放、改动清单与单项撤销、体检横评Web Worker", async ({
  page,
}, info) => {
  test.setTimeout(120000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto("./");
  await page.getByRole("button", { name: "编辑属性与关卡 ▶ Play", exact: true }).click();
  await expect(page.locator(".wb-tabs")).toBeVisible();

  // 1. 百层总览 + 魂魄校验 + 批量缩放
  const overviewTab = page.locator('[data-wb="overview"]');
  await overviewTab.scrollIntoViewIfNeeded();
  await overviewTab.click();
  await expect(page.getByText("100 层 / 20 Boss")).toBeVisible();
  await expect(page.getByText("41 / 41")).toBeVisible();
  await expect(page.getByText("全部精确 25 魂")).toBeVisible();

  const overflowOverview = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflowOverview).toBe(false);
  await page.screenshot({
    path: `${artifacts}/${info.project.name}-wb-overview.png`,
  });

  // 选中第5章仅Boss，缩放生命倍率 × 1.15
  await page.locator('[data-bt-action="scale-preset"][data-id="81:100"]').click();
  await page.locator('[data-bt-input="scaleScope"]').selectOption("boss");
  await page.locator('[data-bt-input="scaleHp"]').fill("1.15");
  await page.locator('[data-bt-action="apply-scale"]').click();

  // 改动清单徽章应更新为 > 0（第5章有4个Boss关，至少4项敌组改动）
  const diffTab = page.locator('[data-wb="diff"]');
  await expect(diffTab).toContainText(/改动 · [1-9]\d*/);
  const beforeCount = Number((await diffTab.textContent())?.match(/\d+/)?.[0] ?? 0);
  expect(beforeCount).toBeGreaterThanOrEqual(4);

  // 2. 改动清单 + 单项撤销
  await diffTab.scrollIntoViewIfNeeded();
  await diffTab.click();
  await expect(page.getByText(/当前草稿改动清单/)).toBeVisible();
  const overflowDiff = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflowDiff).toBe(false);
  await page.screenshot({
    path: `${artifacts}/${info.project.name}-wb-diff.png`,
  });

  // 单项撤销第一条改动，数量应减 1
  await page.locator('[data-bt-action="revert-diff"]').first().click();
  await expect(diffTab).toHaveText(`改动 · ${beforeCount - 1}`);

  // 3. 体检横评（百层全流程页签 + 41物种强度横评 Web Worker 实跑）
  const auditTab = page.locator('[data-wb="audit"]');
  await auditTab.scrollIntoViewIfNeeded();
  await auditTab.click();
  await expect(page.locator('[data-bt-action="subtab"][data-id="campaign"]')).toBeVisible();
  await expect(page.locator('[data-bt-action="subtab"][data-id="benchmark"]')).toBeVisible();
  await page.screenshot({
    path: `${artifacts}/${info.project.name}-wb-audit-campaign.png`,
  });

  // 切换到 41 物种分职责边际横评榜并运行后台 Worker
  await page.locator('[data-bt-action="subtab"][data-id="benchmark"]').click();
  await page.locator('[data-bt-action="run-benchmark"]').click();
  await expect(page.getByText("41 物种同级同阶强度横评已完成")).toBeVisible({
    timeout: 90000,
  });
  await expect(page.locator("#wb-tools tbody tr")).toHaveCount(41);

  const overflowBench = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflowBench).toBe(false);
  await page.screenshot({
    path: `${artifacts}/${info.project.name}-wb-audit-benchmark.png`,
  });

  // 切换到 ③ 流派圆桌 & 自定义5v5，实跑预设品阶矩阵 + 自定义 5v5 双边对称对抗
  await page.locator('[data-bt-action="subtab"][data-id="meta"]').click();
  await expect(page.locator('[data-bt-action="run-meta"]')).toBeVisible();
  await expect(page.locator('[data-bt-action="run-custom"]')).toBeVisible();
  await page.locator('[data-bt-input="metaSeeds"]').selectOption("2");
  await page.locator('[data-bt-action="meta-pool"][data-id="legendary"]').click();
  await page.locator('[data-bt-action="run-meta"]').click();
  await expect(page.getByText("品阶流派圆桌矩阵已完成")).toBeVisible({
    timeout: 60000,
  });
  await page.locator('[data-bt-input="customSeeds"]').selectOption("3");
  await page.locator('[data-bt-action="run-custom"]').click();
  await expect(page.getByText("自定义 5v5 主客双边对抗已完成")).toBeVisible({
    timeout: 60000,
  });
  await expect(page.getByText(/A 队双边综合胜率/)).toBeVisible();

  const overflowMeta = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflowMeta).toBe(false);
  await page.screenshot({
    path: `${artifacts}/${info.project.name}-wb-audit-meta.png`,
    fullPage: true,
  });

  expect(errors).toEqual([]);
});
