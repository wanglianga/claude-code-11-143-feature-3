/**
 * 标定室预设数据：严格按题目给定的“源真机构”生成观测，
 * 但源真参数只用于造数与测试对照，绝不作为拟合答案注入求解器初值。
 *
 * 标准案例：d=4、r=1、l=q=3 的正装配支（sign=+1），
 * θ 在 0.3~1.5 弧度取 9 个等距点（步长 0.15）；
 * 前 8 点加幅度 ≤0.005 的确定性伪扰动；第 9 点横向加 0.2（拖错偏点）。
 * 强拖点案例：在标准数据上把第 9 点再大幅拖远，使界内所有候选都无法满足硬 E。
 */
import { branchRoot, circleIntersections, crankB, fixedD, TAU } from './geometry';
import type {
  AssemblySign,
  CalibSpec,
  ObservationVersion,
  ObsPoint,
  Params3,
} from './types';

export const STANDARD_D = 4;
export const TRUE_PARAMS: Params3 = { r: 1, l: 3, q: 3 };
export const TRUE_SIGN: AssemblySign = 1;
export const THETA_LO = 0.3;
export const THETA_HI = 1.5;
export const OBS_COUNT = 9;
export const THETA_STEP = (THETA_HI - THETA_LO) / (OBS_COUNT - 1); // 0.15
export const OUTLIER_INDEX = OBS_COUNT - 1; // 第 9 点（下标 8）
export const OUTLIER_SHIFT_X = 0.2;
export const NOISE_AMP = 0.005;
/** 强拖点案例中第 9 点在 +0.2 基础上的额外拖移（世界坐标）。 */
export const SEVERE_DRAG = { dx: 3.0, dy: 2.0 } as const;

export const PRESET_CREATED_AT = '2026-12-04T00:00:00.000Z';

export const DEFAULT_SPEC: CalibSpec = {
  d: STANDARD_D,
  sign: TRUE_SIGN,
  bounds: { r: [0.8, 1.2], l: [2.8, 3.2], q: [2.8, 3.2] },
  E: 0.5,
  huberDelta: 0.03,
  criterion: 'sse',
  locks: { r: null, l: null, q: null },
};

let uidCounter = 0;
/** 稳定 id 工具（与齿轮台 uid 风格一致；计数保证同批不撞）。 */
export function labUid(prefix: string): string {
  uidCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${uidCounter}`;
}

/** 确定性 LCG（Numerical Recipes 常数），同一 seed 每次造数完全一致。 */
function makeLcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296; // [0,1)
  };
}

/** 题目规定的 9 个驱动角：0.30, 0.45, ..., 1.50（弧度，严格递增）。 */
export function standardThetas(): number[] {
  return Array.from({ length: OBS_COUNT }, (_, i) =>
    Number((THETA_LO + i * THETA_STEP).toFixed(12)),
  );
}

/** 用源真机构 + 固定正支计算某 θ 的真实 C。 */
export function trueCAt(theta: number, p: Params3 = TRUE_PARAMS, sign: AssemblySign = TRUE_SIGN) {
  const B = crankB(theta, p.r);
  const roots = circleIntersections(B, fixedD(STANDARD_D), p.l, p.q);
  const c = branchRoot(roots, sign);
  if (!c) throw new Error('源真机构在预设角上几何不可解，预设数据非法');
  return c;
}

/**
 * 生成标准 9 点观测（含确定性小扰动与第 9 点 +0.2 横向偏移）。
 * 点 id 固定为 obs-p1..obs-p9，便于版本间追踪同一标记。
 */
export function buildStandardPoints(): ObsPoint[] {
  const rnd = makeLcg(20261204);
  const thetas = standardThetas();
  return thetas.map((theta, i) => {
    const c = trueCAt(theta);
    let x = c.x;
    let y = c.y;
    if (i < OUTLIER_INDEX) {
      // 前 8 点：随机方向 + 半径 ≤0.005 的确定扰动（欧氏位移长度不超过 0.005）
      const ang = rnd() * TAU;
      const mag = rnd() * NOISE_AMP;
      const dx = mag * Math.cos(ang);
      const dy = mag * Math.sin(ang);
      x += dx;
      y += dy;
      return {
        id: `obs-p${i + 1}`,
        theta,
        x: Number(x.toFixed(9)),
        y: Number(y.toFixed(9)),
        role: 'main' as const,
        note: `确定性小扰动（模 ${mag.toFixed(5)}≤0.005，方向角 ${ang.toFixed(3)}）`,
      };
    }
    // 第 9 点：横向 +0.2（一次拖错），不带小扰动
    x += OUTLIER_SHIFT_X;
    return {
      id: `obs-p${i + 1}`,
      theta,
      x: Number(x.toFixed(9)),
      y: Number(y.toFixed(9)),
      role: 'outlier' as const,
      note: `拖错偏点：横向 +${OUTLIER_SHIFT_X}（主体仅小扰动）`,
    };
  });
}

/** 强拖点案例：第 9 点在标准偏移基础上再大幅拖远，制造所有候选均难合规的局面。 */
export function buildSeverePoints(): ObsPoint[] {
  const pts = buildStandardPoints();
  const last = pts[OUTLIER_INDEX]!;
  const dragged: ObsPoint = {
    ...last,
    x: Number((last.x + SEVERE_DRAG.dx).toFixed(9)),
    y: Number((last.y + SEVERE_DRAG.dy).toFixed(9)),
    note: `强拖点：在 +0.2 基础上再拖 (${SEVERE_DRAG.dx}, ${SEVERE_DRAG.dy})，界内机构无法把该点压到 E=${DEFAULT_SPEC.E} 内`,
  };
  return pts.map((p, i) => (i === OUTLIER_INDEX ? dragged : p));
}

export type PresetKind = 'standard' | 'severe';

/** 构造一个预设观测版本（版本 id 固定，便于测试与导入对照）。 */
export function buildPresetVersion(kind: PresetKind, now: string = PRESET_CREATED_AT): ObservationVersion {
  const points = kind === 'standard' ? buildStandardPoints() : buildSeverePoints();
  return {
    id: kind === 'standard' ? 'ver-preset-standard' : 'ver-preset-severe',
    parentId: null,
    createdAt: now,
    label: kind === 'standard' ? '标准标定数据（9 点 · 第 9 点 +0.2 偏点）' : '强拖点失败案例（第 9 点远拖）',
    origin: kind === 'standard' ? 'preset-standard' : 'preset-severe',
    points,
  };
}

/** 深拷贝规格（锁长为对象，需逐层复制）。 */
export function cloneSpec(spec: CalibSpec): CalibSpec {
  return JSON.parse(JSON.stringify(spec)) as CalibSpec;
}
