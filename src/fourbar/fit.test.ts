/**
 * 拟合器测试：标准预设双准则都能找到合规候选、准则影响符合预期
 * （SSE 更迁就偏点并把杆长推向界；Huber 主体误差更小、杆长估计更接近源真）、
 * 锁长生效、强拖点案例无合规候选、取消令牌可中止并留下原因、尝试记录完整。
 */
import { describe, expect, it } from 'vitest';
import { runFitBundle } from './fit';
import {
  buildSeverePoints,
  buildStandardPoints,
  DEFAULT_SPEC,
  TRUE_PARAMS,
} from './presets';
import type { CalibSpec } from './types';

const NOW = '2026-12-04T00:00:00.000Z';

function specWith(patch: Partial<CalibSpec>): CalibSpec {
  return {
    ...DEFAULT_SPEC,
    ...patch,
    bounds: { ...DEFAULT_SPEC.bounds, ...(patch.bounds ?? {}) },
    locks: { ...DEFAULT_SPEC.locks, ...(patch.locks ?? {}) },
  };
}

describe('标准预设双准则拟合', () => {
  const bundle = runFitBundle(DEFAULT_SPEC, buildStandardPoints(), {}, NOW);

  it('两路候选均在界内、逐点 max e≤E、连续资格通过 → compliant', () => {
    for (const c of [bundle.sse, bundle.huber]) {
      expect(c.status).toBe('compliant');
      expect(c.compliantByE).toBe(true);
      expect(c.maxResidual).toBeLessThanOrEqual(DEFAULT_SPEC.E + 1e-9);
      expect(c.params.r).toBeGreaterThanOrEqual(DEFAULT_SPEC.bounds.r[0] - 1e-9);
      expect(c.params.r).toBeLessThanOrEqual(DEFAULT_SPEC.bounds.r[1] + 1e-9);
      expect(c.params.l).toBeGreaterThanOrEqual(DEFAULT_SPEC.bounds.l[0] - 1e-9);
      expect(c.params.l).toBeLessThanOrEqual(DEFAULT_SPEC.bounds.l[1] + 1e-9);
      expect(c.params.q).toBeGreaterThanOrEqual(DEFAULT_SPEC.bounds.q[0] - 1e-9);
      expect(c.params.q).toBeLessThanOrEqual(DEFAULT_SPEC.bounds.q[1] + 1e-9);
      const q = bundle.qualifications.find((q) => q.id === c.qualificationId)!;
      expect(q.evidence.pass).toBe(true);
      expect(c.perPoint).toHaveLength(9);
    }
  });

  it('保留全部 9 点且每点都有残差、叉积同支、尝试记录含初值与停止原因', () => {
    for (const c of [bundle.sse, bundle.huber]) {
      expect(c.perPoint.every((r) => Number.isFinite(r.residual))).toBe(true);
      expect(c.perPoint.every((r) => Math.sign(r.crossValue) === 1)).toBe(true);
      expect(c.attempts.length).toBeGreaterThanOrEqual(10);
      for (const a of c.attempts) {
        expect(a.stopReason.length).toBeGreaterThan(0);
        expect([a.start.r, a.start.l, a.start.q].every(Number.isFinite)).toBe(true);
        expect([a.best.r, a.best.l, a.best.q].every(Number.isFinite)).toBe(true);
        expect(a.iterations + a.evaluations).toBeGreaterThanOrEqual(0);
      }
      // 网格尝试必须记录扫描点数
      const grid = c.attempts.find((a) => a.kind === 'grid')!;
      expect(grid.label).toContain('13^3=2197');
    }
  });

  it('准则影响：SSE 偏点误差更小但主体更差、杆长被推向界；Huber 主体更稳、参数更接近源真', () => {
    const { sse, huber } = bundle;
    // 平方和为偏点付出更多迁就：第 9 点残差 SSE < Huber
    expect(sse.outlierResidual!).toBeLessThan(huber.outlierResidual!);
    // Huber 主体 8 点平均/最大误差更小
    expect(huber.mainMeanResidual).toBeLessThan(sse.mainMeanResidual);
    expect(huber.mainMaxResidual).toBeLessThan(sse.mainMaxResidual);
    // SSE 把 r 压到下界附近、l 推向上界附近（偏点杠杆的真实表现）
    expect(sse.params.r).toBeLessThan(0.82);
    expect(sse.params.l).toBeGreaterThan(3.15);
    // Huber 杆长估计更接近源真 (1,3,3)
    const dist = (p: { r: number; l: number; q: number }) =>
      Math.hypot(p.r - TRUE_PARAMS.r, p.l - TRUE_PARAMS.l, p.q - TRUE_PARAMS.q);
    expect(dist(huber.params)).toBeLessThan(dist(sse.params));
    expect(huber.params.r).toBeGreaterThan(0.84);
    expect(huber.params.r).toBeLessThan(0.96);
    expect(huber.params.l).toBeGreaterThan(3.04);
    expect(huber.params.l).toBeLessThan(3.18);
    expect(huber.params.q).toBeGreaterThan(2.97);
    expect(huber.params.q).toBeLessThan(3.03);
  });

  it('锁定 r=1 时两路候选的 r 都严格等于锁定值且仍合规', () => {
    const locked = specWith({ locks: { r: 1, l: null, q: null } });
    const b = runFitBundle(locked, buildStandardPoints(), {}, NOW);
    for (const c of [b.sse, b.huber]) {
      expect(c.params.r).toBeCloseTo(1, 12);
      expect(c.locks.r).toBe(1);
      expect(c.status).toBe('compliant');
    }
  });
});

describe('强拖点失败案例', () => {
  it('所有候选都无法满足硬 E：状态 rejected-e，且 q 环带下界已超过 E', () => {
    const severe = buildSeverePoints();
    const bundle = runFitBundle(DEFAULT_SPEC, severe, {}, NOW);
    for (const c of [bundle.sse, bundle.huber]) {
      expect(c.status).toBe('rejected-e');
      expect(c.compliantByE).toBe(false);
      expect(c.maxResidual).toBeGreaterThan(DEFAULT_SPEC.E);
    }
    // 解析上界证明：任何界内 q 都不可能把第 9 点压进 E
    const last = severe[8]!;
    const rho = Math.hypot(last.x - 4, last.y);
    expect(rho - DEFAULT_SPEC.bounds.q[1]).toBeGreaterThan(DEFAULT_SPEC.E);
  });
});

describe('取消令牌', () => {
  it('预取消时网格即停、bundle 标记 cancelled 且尝试原因含取消', () => {
    const bundle = runFitBundle(DEFAULT_SPEC, buildStandardPoints(), { cancelled: () => true }, NOW);
    expect(bundle.cancelled).toBe(true);
    for (const c of [bundle.sse, bundle.huber]) {
      expect(c.attempts.some((a) => a.stopReason.includes('取消'))).toBe(true);
    }
  });
});
