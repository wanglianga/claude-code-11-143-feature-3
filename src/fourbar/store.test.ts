/**
 * 标定室仓库 reducer 测试：观测版本/候选/资格/确认机构分离保存；
 * 拖点产生新版本并把旧候选历史化；FIT_DONE 的令牌/版本/规格三重守卫；
 * 确认只接受当前版本的合规候选。
 */
import { describe, expect, it } from 'vitest';
import { createFourBarState, fourBarReducer } from './store';
import { createPresetDocument } from './document';
import { runFitBundle, bindBundleToVersion } from './fit';
import { buildStandardPoints, DEFAULT_SPEC } from './presets';
import { specFingerprint } from './geometry';
import type { FitBundle } from './fit';

function readyState(kind: 'standard' | 'severe' = 'standard') {
  return { ...createFourBarState(kind), hydrated: true };
}

/** 用当前文档规格/版本现场跑一个 bundle（模拟 provider 的异步完成载荷）。 */
function bundleForCurrent(state: ReturnType<typeof readyState>): { bundle: FitBundle; obsVersionId: string; specKey: string } {
  const doc = state.doc;
  const version = doc.obsVersions.find((v) => v.id === doc.currentObsId)!;
  const bundle = bindBundleToVersion(runFitBundle(doc.spec, version.points), version.id);
  return { bundle, obsVersionId: version.id, specKey: specFingerprint(doc.spec) };
}

describe('FourBar reducer 分离保存', () => {
  it('初始标准文档自带双候选与资格，job 空闲', () => {
    const s = readyState();
    expect(s.doc.candidates).toHaveLength(2);
    expect(s.doc.qualifications).toHaveLength(2);
    expect(s.job.status).toBe('idle');
    expect(s.doc.confirmed).toBeNull();
  });

  it('拖点提交：追加新版本、切换 currentObsId、旧候选全部历史化并清空选择', () => {
    let s = readyState();
    const oldCandidateIds = s.doc.candidates.map((c) => c.id);
    const version = {
      id: 'ver-drag-1', parentId: s.doc.currentObsId, createdAt: 't', label: '拖点', origin: 'drag' as const,
      points: s.doc.obsVersions[0]!.points.map((p) => (p.id === 'obs-p9' ? { ...p, x: p.x + 0.5 } : p)),
    };
    s = fourBarReducer(s, { type: 'COMMIT_DRAG', version, pointId: 'obs-p9' });
    expect(s.doc.obsVersions).toHaveLength(2);
    expect(s.doc.currentObsId).toBe('ver-drag-1');
    expect(s.doc.selectedPointId).toBe('obs-p9');
    expect(s.doc.selectedCandidateId).toBeNull();
    expect(s.doc.candidates.every((c) => c.historical)).toBe(true);
    expect(oldCandidateIds.length).toBe(2);
    // 原版本点未被覆盖
    expect(s.doc.obsVersions[0]!.points[8]!.x).not.toBeCloseTo(s.doc.obsVersions[1]!.points[8]!.x, 6);
  });

  it('FIT_DONE 令牌不匹配时被丢弃（旧求解晚到不改状态）', () => {
    let s = readyState();
    s = fourBarReducer(s, { type: 'FIT_START', token: 7 });
    const payload = bundleForCurrent(s);
    const before = s.doc.candidates.length;
    s = fourBarReducer(s, { type: 'FIT_DONE', token: 8, ...payload });
    expect(s.doc.candidates).toHaveLength(before);
    expect(s.job.status).toBe('running');
  });

  it('FIT_DONE 归属版本/规格不符时被丢弃', () => {
    let s = readyState();
    s = fourBarReducer(s, { type: 'FIT_START', token: 1 });
    const payload = bundleForCurrent(s);
    // 模拟规格已被改成另一套（指纹不同）
    s = fourBarReducer(s, { type: 'SPEC_REPLACE', spec: { ...s.doc.spec, E: 9 } });
    s = fourBarReducer(s, { type: 'FIT_DONE', token: 1, ...payload });
    // SPEC_REPLACE 已把旧候选历史化（仍为 2 条），迟到结果不得追加
    expect(s.doc.candidates).toHaveLength(2);
  });

  it('合法 FIT_DONE 追加双候选+资格并按活动准则选择', () => {
    let s = readyState();
    s = fourBarReducer(s, { type: 'FIT_START', token: 1 });
    const payload = bundleForCurrent(s);
    s = fourBarReducer(s, { type: 'FIT_DONE', token: 1, ...payload });
    expect(s.doc.candidates).toHaveLength(4);
    expect(s.doc.qualifications).toHaveLength(4);
    expect(s.job.status).toBe('done');
    const preferred = s.doc.spec.criterion === 'huber' ? payload.bundle.huber : payload.bundle.sse;
    expect(s.doc.selectedCandidateId).toBe(preferred.id);
  });

  it('SET_CRITERION 切换活动准则并选中对应当前候选，不历史化', () => {
    let s = readyState();
    s = fourBarReducer(s, { type: 'SET_CRITERION', criterion: 'huber' });
    expect(s.doc.spec.criterion).toBe('huber');
    const huber = s.doc.candidates.find((c) => c.criterion === 'huber')!;
    expect(s.doc.selectedCandidateId).toBe(huber.id);
    expect(s.doc.candidates.every((c) => !c.historical)).toBe(true);
  });

  it('CONFIRM 只接受当前版本合规候选，生成独立机构快照', () => {
    let s = readyState();
    const compliant = s.doc.candidates.find((c) => c.status === 'compliant')!;
    s = fourBarReducer(s, { type: 'CONFIRM', candidateId: compliant.id });
    expect(s.doc.confirmed).not.toBeNull();
    expect(s.doc.confirmed?.params).toEqual(compliant.params);
    expect(s.doc.confirmed?.sign).toBe(1);
    // 确认后再拖点：旧候选历史化，但已确认机构快照不变（独立播放）
    const confirmedBefore = s.doc.confirmed!;
    const version = {
      id: 'ver-drag-2', parentId: s.doc.currentObsId, createdAt: 't2', label: '拖点', origin: 'drag' as const,
      points: s.doc.obsVersions[0]!.points.map((p) => ({ ...p })),
    };
    s = fourBarReducer(s, { type: 'COMMIT_DRAG', version, pointId: 'obs-p1' });
    expect(s.doc.confirmed).toEqual(confirmedBefore);
  });

  it('强拖点文档的 rejected 候选不能被确认', () => {
    let s = { ...createFourBarState('severe'), hydrated: true };
    const rejected = s.doc.candidates[0]!;
    expect(rejected.status).toBe('rejected-e');
    s = fourBarReducer(s, { type: 'CONFIRM', candidateId: rejected.id });
    expect(s.doc.confirmed).toBeNull();
  });

  it('LOAD_DOC 替换整份文档并重置 job', () => {
    let s = readyState();
    s = fourBarReducer(s, { type: 'FIT_START', token: 3 });
    const other = createPresetDocument('severe');
    s = fourBarReducer(s, { type: 'LOAD_DOC', doc: other, token: 9 });
    expect(s.doc).toBe(other);
    expect(s.job.status).toBe('idle');
    expect(s.job.token).toBe(9);
    expect(s.hydrated).toBe(true);
  });

  it('默认规格与标准数据满足题目参数约定', () => {
    expect(DEFAULT_SPEC.d).toBe(4);
    expect(DEFAULT_SPEC.E).toBe(0.5);
    expect(DEFAULT_SPEC.huberDelta).toBe(0.03);
    expect(DEFAULT_SPEC.bounds.r).toEqual([0.8, 1.2]);
    expect(DEFAULT_SPEC.bounds.l).toEqual([2.8, 3.2]);
    expect(DEFAULT_SPEC.bounds.q).toEqual([2.8, 3.2]);
    expect(buildStandardPoints()).toHaveLength(9);
  });
});
