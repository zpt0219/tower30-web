import type { Snapshot } from "../core/engine";
import {battlePose} from "./pose";
import {
  collectRangedSpellBolts,
  computeUnitAttackFx,
  spellPalette,
} from "./attack-fx";
import type { Event, Unit } from "../core/model";
import { config as visualConfig } from "../data/load";
import type { Config } from "../core/config";
import { spriteFileName } from "../data/sprite-files";
const sizes = new Map(
  visualConfig.Species.map((s) => [s.Id, s.FrameSize as number]),
);
const images = new Map<string, HTMLImageElement>();
const layouts = new Map<string, "sheet" | "single">();
/** `file` is a bundled asset name (with or without .png) or an uploaded `data:image/png` URL. */
export function spriteUrl(file: string) {
  if (file.startsWith("data:")) return file;
  const fileName = file.endsWith(".png") ? file : `${file}.png`;
  return `${import.meta.env.BASE_URL}assets/${fileName}`;
}
export function registerSprite(id: string, file: string, frameSize = 16) {
  sizes.set(id, frameSize);
  const src = spriteUrl(file);
  let img = images.get(id);
  if (!img || img.getAttribute("src") !== src) {
    img = new Image();
    img.src = src;
    images.set(id, img);
  }
}
/** Registered sheet URL for a unit, for DOM portraits that must match the battlefield. */
export function spriteSource(id: string): string | undefined {
  return images.get(id)?.getAttribute("src") ?? undefined;
}
export function configureSprites(config: Config, assets: Record<string,string> = {}) {
  for (const s of config.Species) {
    layouts.set(s.Id,s.SpriteLayout ?? "sheet");
    registerSprite(s.Id, assets[s.Sprite] ?? spriteFileName(s.Sprite), s.FrameSize);
  }
}
for (const id of [
  "hero",
  "princess",
  ...visualConfig.Species.map((s) => s.Id),
]) {
  registerSprite(id, `${id}.png`, sizes.get(id) ?? 16);
}
export function sprite(
  ctx: CanvasRenderingContext2D,
  id: string,
  x: number,
  y: number,
  size: number,
  frame = 1,
  enemy = false,
  row = 0,
) {
  let img = images.get(id);
  if (!img) {
    registerSprite(id, `${id}.png`, sizes.get(id) ?? 16);
    img = images.get(id);
  }
  if (!img?.complete || !img.naturalWidth) return;
  if (layouts.get(id) === "single") {
    const scale = size / Math.max(img.naturalWidth,img.naturalHeight);
    const w = img.naturalWidth*scale, h = img.naturalHeight*scale;
    ctx.save();ctx.imageSmoothingEnabled=false;
    ctx.translate(x,y);if(enemy)ctx.scale(-1,1);
    ctx.drawImage(img,-w/2,-h,w,h);ctx.restore();return;
  }
  const human=id==="hero"||id==="princess";
  const sy=row*(human?32:(sizes.get(id)??16))+(human?16:0);
  const sh = sizes.get(id) ?? 16;
  const height = size;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  if (enemy) {
    ctx.translate(x, y);
    ctx.scale(-1, 1);
    ctx.drawImage(img, frame * sh, sy, sh, sh, -size / 2, -size, size, height);
  } else
    ctx.drawImage(
      img,
      frame * sh,
      sy,
      sh,
      sh,
      x - size / 2,
      y - size,
      size,
      height,
    );
  ctx.restore();
}
function tree(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  s: number,
  tint: string,
) {
  c.fillStyle = "#342c21";
  c.fillRect(x - 3 * s, y, 6 * s, 40 * s);
  c.fillStyle = tint;
  for (let i = 0; i < 3; i++) {
    c.beginPath();
    c.moveTo(x, y - 65 * s + i * 18 * s);
    c.lineTo(x - 24 * s + i * 3 * s, y - 10 * s + i * 16 * s);
    c.lineTo(x + 24 * s - i * 3 * s, y - 10 * s + i * 16 * s);
    c.closePath();
    c.fill();
  }
}
export function drawBattle(
  canvas: HTMLCanvasElement,
  s: Snapshot,
  previous: Snapshot["battle"],
  alpha: number,
  paused: boolean,
  names: (id: string) => string,
  visualSeconds=0,
  skillNames?: (id: string) => string,
) {
  const rect = canvas.getBoundingClientRect(),
    dpr = Math.min(devicePixelRatio, 2),
    w = rect.width,
    h = rect.height;
  if (w < 1 || h < 1) return;
  if (
    canvas.width !== Math.round(w * dpr) ||
    canvas.height !== Math.round(h * dpr)
  ) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const c = canvas.getContext("2d")!;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const sky = c.createLinearGradient(0, 0, 0, h);
  const palette =
    s.arenaBackground === "coast"
      ? ["#668c99", "#a7bdba", "#a59c72", "#6a7b63"]
      : s.arenaBackground === "dragon"
        ? ["#5d5059", "#9d7870", "#76634e", "#51453d"]
        : s.arenaBackground === "castle"
          ? ["#555f6c", "#8e939a", "#757b70", "#424b42"]
          : ["#45675d", "#80978a", "#727d53", "#414d38"];
  sky.addColorStop(0, palette[0]!);
  sky.addColorStop(0.48, palette[1]!);
  sky.addColorStop(0.49, palette[2]!);
  sky.addColorStop(1, palette[3]!);
  c.fillStyle = sky;
  c.fillRect(0, 0, w, h);
  c.fillStyle = "#a3ae8c35";
  c.beginPath();
  c.moveTo(w * 0.4, h * 0.15);
  c.lineTo(w * 0.8, h * 0.8);
  c.lineTo(w * 0.56, h * 0.8);
  c.fill();
  for (let i = 0; i < 20; i++)
    tree(
      c,
      (i * w) / 19,
      h * 0.33 + (i % 3) * 9,
      0.75 + (i % 4) * 0.18,
      i % 2 ? "#35594b" : "#2b4a40",
    );
  const px = (x: number) => ((x + 12.5) / 25) * w,
    pz = (z: number) => h * 0.53 + (z / 12) * h * 0.57;
  c.fillStyle = "#bcb18333";
  c.beginPath();
  c.ellipse(w * 0.5, h * 0.64, w * 0.45, h * 0.3, 0, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = "#d3c9a413";
  c.lineWidth = 1;
  for (let z = -5; z <= 5; z += 2) {
    c.beginPath();
    c.moveTo(0, pz(z));
    c.lineTo(w, pz(z));
    c.stroke();
  }
  for (let x = -12; x <= 12; x += 2) {
    c.beginPath();
    c.moveTo(px(x), pz(-5));
    c.lineTo(px(x), pz(5));
    c.stroke();
  }
  for (let i = 0; i < 70; i++) {
    const x = (i * 127 + 63) % Math.round(w),
      y = h * 0.45 + ((i * 73) % Math.max(1, Math.round(h * 0.52)));
    c.fillStyle = i % 5 === 0 ? "#c2ae7244" : "#a2ac7240";
    c.fillRect(x, y, 2 + (i % 3), 2);
  }
  const b = s.battle;
  if (!b) return;
  for (const zone of b.zones) {
    c.fillStyle =
      zone.kind === "poison_cloud" || zone.kind === "acid_pool"
        ? "#a0bc4749"
        : zone.kind === "gloom" || zone.kind === "purgatory"
          ? "#7f64a849"
          : zone.kind === "blizzard"
            ? "#7fcbe049"
            : zone.kind === "mushroom_carpet"
              ? "#6fd49949"
              : "#eaa14442";
    c.strokeStyle = "#f8d18c99";
    c.beginPath();
    c.ellipse(px(zone.x), pz(zone.z), Math.abs(px(zone.x+zone.radius)-px(zone.x)), Math.abs(pz(zone.z+zone.radius)-pz(zone.z)), 0, 0, Math.PI*2);
    c.fill(); c.stroke();
  }
  const interp = (u: Unit) => {
    const prev = previous?.units.find((v) => v.id === u.id);
    return {
      x: prev ? prev.x + (u.x - prev.x) * alpha : u.x,
      z: prev ? prev.z + (u.z - prev.z) * alpha : u.z,
    };
  };
  const units = [...b.units].sort((a, b) => a.z - b.z);
  const unitSize = Math.max(26, Math.min(48, h * 0.14));
  const battleOrigin = s.seconds - b.seconds;
  const battleNow = b.result ? b.seconds : Math.max(b.seconds, visualSeconds);
  const unitScreenPos = (unit: Unit) => {
    const pos = interp(unit);
    return { x: px(pos.x), y: pz(pos.z) };
  };
  const slashQueue: {
    progress: number;
    targetX: number;
    targetY: number;
    critical: boolean;
    color: string;
    dirX: number;
  }[] = [];
  for (const u of units) {
    const basePos = unitScreenPos(u),
      size = unitSize;
    const fx = computeUnitAttackFx(
      u,
      b.units,
      s.events,
      battleOrigin,
      battleNow,
      b.result,
      size,
      unitScreenPos,
    );
    const x = basePos.x + fx.dx;
    const y = basePos.y + fx.dy;
    if (fx.slash) {
      slashQueue.push({ ...fx.slash, dirX: fx.castDirX });
    }
    c.save();
    c.globalAlpha = u.hp <= 0 ? 0.22 : u.entry > 0 ? 0.55 : u.invuln > 0 ? 0.58 : u.stealth > 0 ? 0.42 : 1;
    c.fillStyle = "#17261b70";
    c.beginPath();
    c.ellipse(
      x,
      basePos.y + size * 0.08,
      size * (0.65 + fx.lungeAmount * 0.14),
      size * 0.2,
      0,
      0,
      Math.PI * 2,
    );
    c.fill();
    if (u.action?.kind === "ultimate") {
      c.strokeStyle = "#ffe1a4";
      c.lineWidth = 3;
      c.beginPath();
      c.ellipse(
        x,
        basePos.y + size * 0.08,
        size * 0.85,
        size * 0.28,
        0,
        0,
        Math.PI * 2,
      );
      c.stroke();
    }
    const pose=battlePose(u,previous?.units.find(v=>v.id===u.id),b.units,b.result,visualSeconds,sizes.get(u.kind)??16);
    // Manta-style split afterimages during brief invulnerability frames
    if (u.hp > 0 && u.invuln > 0) {
      c.save();
      c.globalAlpha = 0.28;
      sprite(c, u.kind, x - size * 0.28, y - 2, size, pose.frame, false, pose.row);
      sprite(c, u.kind, x + size * 0.28, y - 2, size, pose.frame, false, pose.row);
      c.restore();
    }
    sprite(
      c,
      u.kind,
      x,
      y,
      size,
      pose.frame,
      false,
      pose.row,
    );
    if (u.hp > 0 && u.invuln > 0) {
      c.save();
      c.strokeStyle = "#9ef5ff";
      c.lineWidth = 2.5;
      c.shadowColor = "#7eeeff";
      c.shadowBlur = 12;
      c.beginPath();
      c.ellipse(x, y - size * 0.5, size * 0.72, size * 0.92, 0, 0, Math.PI * 2);
      c.stroke();
      c.restore();
    } else if (u.hp > 0 && u.superArmor > 0) {
      c.save();
      c.strokeStyle = "#ffd166";
      c.lineWidth = 2.5;
      c.shadowColor = "#ffb703";
      c.shadowBlur = 10;
      c.beginPath();
      c.ellipse(x, y - size * 0.5, size * 0.68, size * 0.88, 0, 0, Math.PI * 2);
      c.stroke();
      c.restore();
    }
    if (fx.castingFlare > 0.05) {
      const flareX = x + fx.castDirX * size * 0.44;
      const flareY = y - size * 0.5;
      const r = size * (0.14 + 0.18 * fx.castingFlare);
      c.save();
      c.globalAlpha = Math.min(0.9, fx.castingFlare * 0.95);
      c.fillStyle = fx.palette.glow;
      c.shadowColor = fx.palette.glow;
      c.shadowBlur = 12;
      c.beginPath();
      c.arc(flareX, flareY, r, 0, Math.PI * 2);
      c.fill();
      c.strokeStyle = fx.palette.ring;
      c.lineWidth = 1.6;
      c.beginPath();
      c.arc(flareX, flareY, r * 1.45, 0, Math.PI * 2);
      c.stroke();
      c.fillStyle = fx.palette.core;
      c.beginPath();
      c.arc(flareX, flareY, r * 0.45, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }
    if (u.hp > 0 && u.barrier > 0) {
      c.strokeStyle = "#c6f4e7"; c.lineWidth = 2;
      c.beginPath(); c.ellipse(x,y-size*.5,size*.65,size*.9,0,0,Math.PI*2); c.stroke();
    }
    c.globalAlpha = 1;
    if (u.hp > 0) {
      const barW = Math.max(54, size * 1.8),
        barY = y - size * 1.5;
      c.fillStyle = "#1d2d24";
      c.fillRect(x - barW / 2, barY, barW, 7);
      c.fillStyle = u.enemy ? "#d68a70" : "#9dc795";
      const hpW = Math.max(0, Math.min(barW - 2, ((barW - 2) * u.hp) / u.attributes.MaxHp));
      c.fillRect(
        x - barW / 2 + 1,
        barY + 1,
        hpW,
        5,
      );
      if (u.barrier > 0) {
        const shieldW = Math.min(barW - 2, ((barW - 2) * u.barrier) / u.attributes.MaxHp);
        c.fillStyle = "#8ceadf";
        c.fillRect(x - barW / 2 + 1, barY + 1, shieldW, 2);
      }
      c.fillStyle = "#1d2d24";
      c.fillRect(x - barW / 2, barY + 9, barW, 4);
      c.fillStyle = "#e6c174";
      c.fillRect(
        x - barW / 2 + 1,
        barY + 10,
        ((barW - 2) * u.energy) / 1000,
        2,
      );
      c.font = "bold 13px sans-serif";
      c.textAlign = "center";
      c.fillStyle = "#fff2d4";
      c.shadowColor = "#10291c";
      c.shadowBlur = 4;
      c.fillText(names(u.kind), x, y + size * 0.45);
      const statusTags = [
        u.invuln > 0 ? "无敌" : "",
        u.superArmor > 0 ? "霸体" : "",
        u.petrify > 0 ? "石化" : "",
        u.undying > 0 ? "不死" : "",
        u.stealth > 0 ? "隐身" : "",
        u.dotTime > 0 ? "持续伤害" : "",
        u.stacks.poison?.count ? `毒${u.stacks.poison.count}` : "",
        u.stacks.burn?.count ? `灼烧${u.stacks.burn.count}` : "",
        u.stacks.chill?.count ? `冰寒${u.stacks.chill.count}` : "",
        u.healBlock > 0 ? "重伤" : "",
        u.haste > 0 ? "加速" : "",
        u.stun > 0 ? "眩晕" : "",
        u.silence > 0 ? "沉默" : "",
        u.root > 0 ? "定身" : "",
        u.blind > 0 ? "致盲" : "",
        u.disarm > 0 ? "缴械" : "",
        u.weaken > 0 ? "弱化" : "",
        u.vuln > 0 ? "易伤" : "",
        u.physicalGuard > 0 ? "物防" : "",
        u.spellGuard > 0 ? "法防" : "",
        u.taunt > 0 ? "受嘲讽" : "",
        u.shield > 0 ? "减伤" : "",
        u.armorBreak > 0 ? "破甲" : "",
        u.resBreak > 0 ? "破魔" : "",
        u.slow > 0 ? "减速" : "",
      ].filter(Boolean);
      if (statusTags.length) {
        const hasHardCc = u.petrify > 0 || u.stun > 0 || u.silence > 0 || u.root > 0 || u.disarm > 0;
        const hasDot = (u.stacks.poison?.count ?? 0) > 0 || (u.stacks.burn?.count ?? 0) > 0 || u.healBlock > 0;
        c.fillStyle = hasHardCc ? "#ffb299" : hasDot ? "#e5b8ff" : "#b4e7ed";
        c.fillText(statusTags.slice(0, 2).join(" · "), x, y + size * 0.45 + 17);
      }
      if (u.action) {
        const label =
          u.action.kind === "ultimate"
            ? `★ ${skillNames ? skillNames(u.action.skill) : "大招吟唱"}`
            : u.action.kind === "auto"
              ? skillNames
                ? skillNames(u.action.skill)
                : "自动技能"
              : "普攻前摇";
        c.fillStyle = u.action.kind === "ultimate" ? "#ffe38e" : u.action.kind === "auto" ? "#c8f2e4" : "#f9de9c";
        c.fillText(label, x, barY - 7);
      }
    }
    c.restore();
  }
  // Melee slash arcs & impact sparks
  for (const sl of slashQueue) {
    const fade = Math.max(0, 1 - sl.progress);
    const radius = unitSize * (0.42 + sl.progress * 0.26);
    const baseAngle = sl.dirX >= 0 ? 0 : Math.PI;
    c.save();
    c.globalAlpha = fade * 0.92;
    c.strokeStyle = sl.color;
    c.lineWidth = sl.critical ? 4.5 : 3.2;
    c.lineCap = "round";
    c.shadowColor = sl.color;
    c.shadowBlur = 10;
    c.beginPath();
    c.arc(sl.targetX, sl.targetY, radius, baseAngle - 0.95, baseAngle + 0.95);
    c.stroke();
    c.strokeStyle = "#fffdf2";
    c.lineWidth = 1.6;
    c.beginPath();
    c.arc(sl.targetX, sl.targetY, radius * 0.86, baseAngle - 0.65, baseAngle + 0.65);
    c.stroke();
    c.restore();
  }

  // Real core ranged projectiles (enhanced glowing spell bolts with directional trail)
  const unitById = new Map(b.units.map((u) => [u.id, u]));
  for (const p of b.projectiles) {
    const owner = unitById.get(p.owner);
    const target = unitById.get(p.target);
    const palette = spellPalette(owner?.kind ?? "", p.rule.Family);
    const old = previous?.projectiles.find((v) => v.id === p.id);
    const curX = old ? old.x + (p.x - old.x) * alpha : p.x;
    const curZ = old ? old.z + (p.z - old.z) * alpha : p.z;
    const sx = px(curX);
    const sy = pz(curZ) - unitSize * 0.45;
    let vx = old ? px(p.x) - px(old.x) : target ? px(target.x) - sx : owner?.enemy ? -1 : 1;
    let vy = old ? pz(p.z) - pz(old.z) : target ? pz(target.z) - unitSize * 0.45 - sy : 0;
    const len = Math.hypot(vx, vy) || 1;
    vx /= len;
    vy /= len;
    const tailLen = Math.max(16, unitSize * 0.55);
    c.save();
    const grad = c.createLinearGradient(sx, sy, sx - vx * tailLen, sy - vy * tailLen);
    grad.addColorStop(0, palette.glow);
    grad.addColorStop(1, "rgba(255,255,255,0)");
    c.strokeStyle = grad;
    c.lineWidth = 5;
    c.lineCap = "round";
    c.beginPath();
    c.moveTo(sx, sy);
    c.lineTo(sx - vx * tailLen, sy - vy * tailLen);
    c.stroke();
    c.fillStyle = palette.glow;
    c.shadowColor = palette.glow;
    c.shadowBlur = 12;
    c.beginPath();
    c.arc(sx, sy, 5.5, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = palette.core;
    c.beginPath();
    c.arc(sx, sy, 2.6, 0, Math.PI * 2);
    c.fill();
    c.restore();
  }

  // Synthesized visual spell bolts & beams for instant ranged skills/ultimates
  const spellBolts = collectRangedSpellBolts(
    b.units,
    s.events,
    battleOrigin,
    battleNow,
    b.result,
  );
  for (const bolt of spellBolts) {
    const actor = unitById.get(bolt.actorId);
    const target = unitById.get(bolt.targetId);
    if (!actor || !target) continue;
    const aPos = unitScreenPos(actor);
    const tPos = unitScreenPos(target);
    const ax = aPos.x + (tPos.x >= aPos.x ? 1 : -1) * unitSize * 0.35;
    const ay = aPos.y - unitSize * 0.5;
    const tx = tPos.x;
    const ty = tPos.y - unitSize * 0.48;
    c.save();
    if (bolt.isBeam) {
      const fade = Math.max(0, 1 - bolt.age / 0.24);
      c.globalAlpha = fade;
      c.strokeStyle = bolt.palette.glow;
      c.lineWidth = bolt.critical ? 7 : 5;
      c.lineCap = "round";
      c.shadowColor = bolt.palette.glow;
      c.shadowBlur = 14;
      c.beginPath();
      c.moveTo(ax, ay);
      c.lineTo(tx, ty);
      c.stroke();
      c.strokeStyle = bolt.palette.core;
      c.lineWidth = 2.2;
      c.beginPath();
      c.moveTo(ax, ay);
      c.lineTo(tx, ty);
      c.stroke();
    } else if (bolt.progress <= 1) {
      const t = Math.max(0, Math.min(1, bolt.progress));
      const arcY = -Math.sin(Math.PI * t) * Math.min(20, unitSize * 0.45);
      const bx = ax + (tx - ax) * t;
      const by = ay + (ty - ay) * t + arcY;
      const prevT = Math.max(0, t - 0.18);
      const prevArcY = -Math.sin(Math.PI * prevT) * Math.min(20, unitSize * 0.45);
      const px0 = ax + (tx - ax) * prevT;
      const py0 = ay + (ty - ay) * prevT + prevArcY;
      const grad = c.createLinearGradient(bx, by, px0, py0);
      grad.addColorStop(0, bolt.palette.glow);
      grad.addColorStop(1, "rgba(255,255,255,0)");
      c.strokeStyle = grad;
      c.lineWidth = bolt.critical ? 6.5 : 5;
      c.lineCap = "round";
      c.beginPath();
      c.moveTo(bx, by);
      c.lineTo(px0, py0);
      c.stroke();
      c.fillStyle = bolt.palette.glow;
      c.shadowColor = bolt.palette.glow;
      c.shadowBlur = 14;
      c.beginPath();
      c.arc(bx, by, bolt.critical ? 7 : 5.5, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = bolt.palette.core;
      c.beginPath();
      c.arc(bx, by, bolt.critical ? 3.2 : 2.5, 0, Math.PI * 2);
      c.fill();
    }
    // Impact burst ring on arrival
    if (bolt.progress >= 0.78) {
      const burstT = Math.min(1, (bolt.progress - 0.78) / 0.82);
      c.globalAlpha = Math.max(0, 1 - burstT) * 0.85;
      c.strokeStyle = bolt.palette.ring;
      c.lineWidth = bolt.critical ? 3 : 2.2;
      c.beginPath();
      c.arc(tx, ty, unitSize * (0.18 + burstT * 0.45), 0, Math.PI * 2);
      c.stroke();
    }
    c.restore();
  }
  for (const e of s.events.filter(
    (e) => ["hit", "heal", "dodge", "control", "cancel", "ward"].includes(e.kind) && visualSeconds-(e.seconds-(s.seconds-b.seconds)) < .85,
  )) {
    const target = b.units.find((u) => u.id === e.target);
    if (!target) continue;
    floating(
      c,
      e,
      px(target.x),
      pz(target.z) - unitSize * 1.4 - Math.max(0,visualSeconds-(e.seconds-(s.seconds-b.seconds))) * 40,
      Math.max(0,visualSeconds-(e.seconds-(s.seconds-b.seconds))),
    );
  }
  if (b.started && !b.result && s.floor % 5 === 0) {
    const enemyAlive = b.units.filter((u) => u.enemy && u.hp > 0);
    const boss = enemyAlive.sort((a, bUnit) => bUnit.attributes.MaxHp - a.attributes.MaxHp)[0];
    if (boss) {
      const compactHud = h < 180;
      const hudW = compactHud ? Math.min(500, w * 0.78) : Math.min(440, w * 0.65);
      const hudX = (w - hudW) / 2;
      const hudY = compactHud ? 4 : 8;
      const hudH = compactHud ? 32 : 48;
      const innerW = hudW - 20;
      const castSuffix =
        boss.action && (boss.action.kind === "ultimate" || boss.action.kind === "auto")
          ? ` · 施放【${skillNames ? skillNames(boss.action.skill) : boss.action.skill}】`
          : "";
      c.save();
      c.fillStyle = "#14261ed8";
      c.strokeStyle = "#d9b978aa";
      c.lineWidth = 1.5;
      c.fillRect(hudX, hudY, hudW, hudH);
      c.strokeRect(hudX, hudY, hudW, hudH);
      if (compactHud) {
        c.font = "bold 11px sans-serif";
        c.fillStyle = "#ffe5a8";
        c.textAlign = "left";
        c.fillText(
          `◆ BOSS · ${names(boss.kind)} · ${boss.rank}阶${castSuffix}`,
          hudX + 10,
          hudY + 13,
        );
        c.textAlign = "right";
        const enText = `能 ${Math.floor(boss.energy)}/1000`;
        c.fillStyle = boss.energy >= 1000 ? "#ffe58f" : "#f2cf7e";
        c.fillText(enText, hudX + hudW - 10, hudY + 13);
        const enW = c.measureText(enText).width;
        c.fillStyle = "#f5ecd7";
        c.fillText(
          `${boss.hp}/${boss.attributes.MaxHp}${boss.barrier > 0 ? `(+${boss.barrier}盾)` : ""} · `,
          hudX + hudW - 10 - enW,
          hudY + 13,
        );
        c.fillStyle = "#0e1a14";
        c.fillRect(hudX + 10, hudY + 17, innerW, 6);
        c.fillStyle = "#d96b52";
        c.fillRect(
          hudX + 11,
          hudY + 18,
          Math.max(0, Math.min(innerW - 2, ((innerW - 2) * boss.hp) / boss.attributes.MaxHp)),
          4,
        );
        if (boss.barrier > 0) {
          c.fillStyle = "#8ceadf";
          c.fillRect(
            hudX + 11,
            hudY + 18,
            Math.min(innerW - 2, ((innerW - 2) * boss.barrier) / boss.attributes.MaxHp),
            2,
          );
        }
        c.fillStyle = "#0e1a14";
        c.fillRect(hudX + 10, hudY + 25, innerW, 4);
        c.fillStyle = boss.energy >= 1000 ? "#ffe58f" : "#e6c174";
        c.fillRect(
          hudX + 11,
          hudY + 26,
          Math.max(0, Math.min(innerW - 2, ((innerW - 2) * boss.energy) / 1000)),
          2,
        );
      } else {
        c.font = "bold 12px sans-serif";
        c.fillStyle = "#ffe5a8";
        c.textAlign = "left";
        c.fillText(
          `◆ BOSS · ${names(boss.kind)} · ${boss.rank}阶${castSuffix}`,
          hudX + 10,
          hudY + 15,
        );
        c.textAlign = "right";
        c.fillStyle = "#f5ecd7";
        c.fillText(
          `${boss.hp} / ${boss.attributes.MaxHp}${boss.barrier > 0 ? ` (+${boss.barrier}盾)` : ""}`,
          hudX + hudW - 10,
          hudY + 15,
        );
        c.fillStyle = "#0e1a14";
        c.fillRect(hudX + 10, hudY + 20, innerW, 7);
        c.fillStyle = "#d96b52";
        c.fillRect(
          hudX + 11,
          hudY + 21,
          Math.max(0, Math.min(innerW - 2, ((innerW - 2) * boss.hp) / boss.attributes.MaxHp)),
          5,
        );
        if (boss.barrier > 0) {
          c.fillStyle = "#8ceadf";
          c.fillRect(
            hudX + 11,
            hudY + 21,
            Math.min(innerW - 2, ((innerW - 2) * boss.barrier) / boss.attributes.MaxHp),
            2,
          );
        }
        c.fillStyle = "#0e1a14";
        c.fillRect(hudX + 10, hudY + 29, innerW, 5);
        c.fillStyle = boss.energy >= 1000 ? "#ffe58f" : "#e6c174";
        c.fillRect(
          hudX + 11,
          hudY + 30,
          Math.max(0, Math.min(innerW - 2, ((innerW - 2) * boss.energy) / 1000)),
          3,
        );
        c.font = "bold 10px sans-serif";
        c.textAlign = "left";
        c.fillStyle = "#d8c59e";
        c.fillText("大招能量", hudX + 10, hudY + 44);
        c.textAlign = "right";
        c.fillStyle = boss.energy >= 1000 ? "#ffe58f" : "#f2cf7e";
        c.fillText(
          `${Math.floor(boss.energy)} / 1000${boss.energy >= 1000 ? " · 就绪" : ""}`,
          hudX + hudW - 10,
          hudY + 44,
        );
      }
      c.restore();
    }
  }
  c.font = "13px sans-serif";
  c.fillStyle = "#edf0c6b0";
  c.textAlign = "left";
  c.fillText(
    s.arenaBackground === "coast"
      ? "海岸战场"
      : s.arenaBackground === "dragon"
        ? "龙境战场"
        : s.arenaBackground === "castle"
          ? "城堡战场"
          : "林地战场",
    16,
    h - 16,
  );
  if (paused && !b.result) {
    c.fillStyle = "#152c2390";
    c.fillRect(0, 0, w, h);
    c.textAlign = "center";
    c.fillStyle = "#f8eacc";
    c.font = "bold 28px serif";
    c.fillText("战斗已暂停", w / 2, h / 2);
    c.font = "16px sans-serif";
    c.fillText("继续后从当前时刻推进", w / 2, h / 2 + 30);
  }
}
function floating(
  c: CanvasRenderingContext2D,
  e: Event,
  x: number,
  y: number,
  ageSeconds: number,
) {
  c.save();
  c.globalAlpha = 1 - ageSeconds/.8;
  c.textAlign = "center";
  c.font = `bold ${e.critical ? 24 : 20}px sans-serif`;
  c.lineWidth = 3;
  c.strokeStyle = "#1c3028";
  const text =
    e.kind === "dodge"
      ? "闪避"
      : e.kind === "control"
        ? "被控!"
        : e.kind === "cancel"
          ? "打断!"
          : e.kind === "ward"
            ? `护盾+${e.amount}`
            : `${e.amount > 0 ? "+" : ""}${e.amount}${e.critical ? "!" : ""}`;
  c.strokeText(text, x, y);
  c.fillStyle =
    e.kind === "control" || e.kind === "cancel"
      ? "#ff9f80"
      : e.kind === "ward"
        ? "#8ceadf"
        : e.amount > 0
          ? "#c5eda2"
          : e.critical
            ? "#ffe3a0"
            : "#fff6e2";
  c.fillText(text, x, y);
  c.restore();
}
