/**
 * 四杆几何核测试：预设造数约定、装配符号叉积约定、Huber 公式、
 * 逐点残差、解析连续区间资格（通过/外切/不相交/重合）与偏点可达下界。
 */
import { describe, expect, it } from 'vitest';
import {
  analyzeInterval,
  circleIntersections,
  cross,
  crankB,
  evaluateAll,
  huberLossScalar,
  predictC,
  qReachLowerBound,
} from './geometry';
import {
  buildSeverePoints,
  buildStandardPoints,
  STANDARD_D,
  standardThetas,
  TRUE_PARAMS,
  TRUE_SIGN,
  THETA_HI,
  THETA_LO,
} from './presets';
import type { CalibSpec } from './types';

const SPEC: CalibSpec = {
  d: STANDARD_D,
  sign: TRUE_SIGN,
  bounds: { r: [0.8, 1.2], l: [2.8, 3.2], q: [2.8, 3.2] },
  E: 0.5,
  huberDelta: 0.03,
  criterion: 'sse',
  locks: { r: null, l: null, q: null },
};

describe('预设观测生成（题目给定数据）', () => {
  it('9 个角在 0.3~1.5 等距且严格递增，步长 0.15', () => {
    const t = standardThetas();
    expect(t).toHaveLength(9);
    expect(t[0]).toBeCloseTo(0.3, 12);
    expect(t[8]).toBeCloseTo(1.5, 12);
    for (let i = 1; i < t.length; i += 1) {
      expect(t[i]!).toBeGreaterThan(t[i - 1]!);
      expect(t[i]! - t[i - 1]!).toBeCloseTo(0.15, 12);
    }
    expect(THETA_LO).toBe(0.3);
    expect(THETA_HI).toBe(1.5);
  });

  it('前 8 点只有 ≤0.005 的确定扰动，第 9 点横向恰加 0.2', () => {
    const pts = buildStandardPoints();
    expect(pts).toHaveLength(9);
    for (let i = 0; i < 8; i += 1) {
      const theta = pts[i]!.theta;
      const B = crankB(theta, TRUE_PARAMS.r);
      const roots = circleIntersections(B, { x: STANDARD_D, y: 0 }, TRUE_PARAMS.l, TRUE_PARAMS.q);
      const trueC = roots.cPlus!;
      const dx = pts[i]!.x - trueC.x;
      const dy = pts[i]!.y - trueC.y;
      expect(Math.hypot(dx, dy)).toBeLessThanOrEqual(0.005 + 1e-6);
      expect(pts[i]!.role).toBe('main');
    }
    const last = pts[8]!;
    const B9 = crankB(1.5, 1);
    const trueC9 = circleIntersections(B9, { x: 4, y: 0 }, 3, 3).cPlus!;
    expect(last.x - trueC9.x).toBeCloseTo(0.2, 6);
    expect(last.y - trueC9.y).toBeCloseTo(0, 6);
    expect(last.role).toBe('outlier');
  });

  it('造数是确定性的（两次构建完全一致）', () => {
    expect(buildStandardPoints()).toEqual(buildStandardPoints());
    expect(buildSeverePoints()[8]).not.toEqual(buildStandardPoints()[8]);
  });
});

describe('装配符号约定', () => {
  it('+ 支根满足 cross(D-B,C-B)=a·h>0，− 支相反', () => {
    const theta = 0.9;
    const B = crankB(theta, 1);
    const roots = circleIntersections(B, { x: 4, y: 0 }, 3, 3);
    expect(roots.state).toBe('two');
    const cvPlus = cross({ x: 4 - B.x, y: -B.y }, { x: roots.cPlus!.x - B.x, y: roots.cPlus!.y - B.y });
    const cvMinus = cross({ x: 4 - B.x, y: -B.y }, { x: roots.cMinus!.x - B.x, y: roots.cMinus!.y - B.y });
    expect(cvPlus).toBeCloseTo(roots.a * roots.height, 8);
    expect(cvPlus).toBeGreaterThan(0);
    expect(cvMinus).toBeLessThan(0);
    const pred = predictC(theta, TRUE_PARAMS, 4, 1);
    expect(pred.ok && pred.c).toEqual(roots.cPlus);
  });

  it('源真机构在全部 9 个观测上同支可解，且最大误差就是第 9 点的 0.2', () => {
    const ev = evaluateAll(buildStandardPoints(), SPEC, TRUE_PARAMS);
    expect(ev.geometryFailures).toBe(0);
    expect(ev.residuals.every((r) => r.rootState === 'two')).toBe(true);
    expect(ev.residuals.every((r) => Math.sign(r.crossValue) === TRUE_SIGN)).toBe(true);
    expect(ev.maxResidual).toBeCloseTo(0.2, 3);
    expect(ev.residuals[8]!.residual).toBeCloseTo(0.2, 3);
    // 前 8 点误差均为小扰动量级
    expect(Math.max(...ev.residuals.slice(0, 8).map((r) => r.residual))).toBeLessThan(0.006);
    // 源真机构本身满足硬 E=0.5（但拟合器不把它当初值答案）
    expect(ev.maxResidual).toBeLessThan(SPEC.E);
  });
});

describe('Huber 损失公式', () => {
  it('e≤δ 取 e²/2；e>δ 取 δ(e−δ/2)', () => {
    expect(huberLossScalar(0.01, 0.03)).toBeCloseTo(0.00005, 12);
    expect(huberLossScalar(0.03, 0.03)).toBeCloseTo(0.5 * 0.0009, 12);
    expect(huberLossScalar(0.1, 0.03)).toBeCloseTo(0.03 * (0.1 - 0.015), 12);
    expect(huberLossScalar(0.2, 0.03)).toBeCloseTo(0.03 * 0.185, 12);
  });
});

describe('连续角区解析资格', () => {
  it('源真机构在 [0.3,1.5] 解析通过：大裕度、无相切、符号全程一致', () => {
    const ev = analyzeInterval(4, TRUE_PARAMS, 1, 0.3, 1.5);
    expect(ev.pass).toBe(true);
    expect(ev.analyticPass).toBe(true);
    expect(ev.tangentThetas).toHaveLength(0);
    expect(ev.outerMargin).toBeGreaterThan(1.5);
    expect(ev.innerMargin).toBeGreaterThan(2.5);
    expect(ev.minHeight).toBeGreaterThan(2);
    expect(ev.denseSignOk).toBe(true);
    expect(ev.denseSamples).toBe(401);
  });

  it('构造区间内外切（a=l+q 恰在 θ=0.9）：判定不通过并报相切角', () => {
    const thetaStar = 0.9;
    const B = crankB(thetaStar, 1);
    const aStar = Math.hypot(4 - B.x, -B.y);
    const L = aStar / 2; // l=q=L 时 a=l+q 在 θ* 外切
    const ev = analyzeInterval(4, { r: 1, l: L, q: L }, 1, 0.3, 1.5);
    expect(ev.analyticPass).toBe(false);
    expect(ev.pass).toBe(false);
    expect(ev.tangentThetas.some((t) => Math.abs(t - thetaStar) < 1e-5)).toBe(true);
    expect(ev.reasons.some((r) => r.includes('相切'))).toBe(true);
  });

  it('两圆不相交（l=q=0.5）：外裕度为负，不通过', () => {
    const ev = analyzeInterval(4, { r: 1, l: 0.5, q: 0.5 }, 1, 0.3, 1.5);
    expect(ev.pass).toBe(false);
    expect(ev.outerMargin).toBeLessThan(0);
  });

  it('区间端点 B 与 D 重合（d=r=4, θ=0）：退化判定不通过', () => {
    const roots = circleIntersections({ x: 4, y: 0 }, { x: 4, y: 0 }, 3, 3);
    expect(roots.state).toBe('coincident-circles');
    const ev = analyzeInterval(4, { r: 4, l: 3, q: 3 }, 1, 0, 0.3);
    expect(ev.centerCoincident).toBe(true);
    expect(ev.pass).toBe(false);
    expect(ev.reasons.some((r) => r.includes('重合'))).toBe(true);
  });

  it('强拖点第 9 点存在远超 E 的 q 环带不可达下界', () => {
    const severe = buildSeverePoints();
    const last = severe[8]!;
    const bound = qReachLowerBound({ x: last.x, y: last.y }, [2.8, 3.2], 4);
    expect(bound).toBeGreaterThan(SPEC.E);
  });
});
