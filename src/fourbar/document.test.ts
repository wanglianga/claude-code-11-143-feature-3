/**
 * 文档序列化/导入独立核验测试：预设文档结构、JSON 往返重算一致、
 * 篡改参数/标记后核验能发现不一致、失败案例的 rejected 状态在恢复后保留。
 */
import { describe, expect, it } from 'vitest';
import {
  createPresetDocument,
  exportDocumentJson,
  importLabDocument,
  importLabDocumentText,
  verifyDocument,
} from './document';
import type { LabDocument } from './types';

describe('预设文档', () => {
  it('标准文档含 1 个观测版本、2 个候选、2 条资格记录，候选合规且默认选 SSE', () => {
    const doc = createPresetDocument('standard');
    expect(doc.format).toBe('fourbar-calibration/v1');
    expect(doc.obsVersions).toHaveLength(1);
    expect(doc.obsVersions[0]!.points).toHaveLength(9);
    expect(doc.candidates).toHaveLength(2);
    expect(doc.qualifications).toHaveLength(2);
    expect(doc.candidates.every((c) => c.status === 'compliant')).toBe(true);
    const selected = doc.candidates.find((c) => c.id === doc.selectedCandidateId)!;
    expect(selected.criterion).toBe('sse');
    expect(doc.confirmed).toBeNull();
    // 候选都带完整规格快照与尝试轨迹
    for (const c of doc.candidates) {
      expect(c.specSnapshot.d).toBe(4);
      expect(c.specSnapshot.sign).toBe(1);
      expect(c.attempts.length).toBeGreaterThan(10);
      expect(c.perPoint).toHaveLength(9);
    }
  });

  it('强拖点文档保留 rejected-e 候选（失败不被隐藏）', () => {
    const doc = createPresetDocument('severe');
    expect(doc.candidates.every((c) => c.status === 'rejected-e')).toBe(true);
    const v = verifyDocument(doc);
    // 存档与重算一致（核验本身通过），但候选业务状态仍是失败
    expect(v.ok).toBe(true);
    expect(doc.candidates[0]!.status).toBe('rejected-e');
  });
});

describe('JSON 导出 / 读入独立核验', () => {
  it('导出后读入：逐点误差与整角区重算全部一致，核验 ok', () => {
    const doc = createPresetDocument('standard');
    const json = exportDocumentJson(doc);
    const res = importLabDocumentText(json, 'fourbar.json');
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error('导入应成功');
    expect(res.verification.ok).toBe(true);
    expect(res.verification.candidateChecks).toHaveLength(2);
    for (const chk of res.verification.candidateChecks) {
      expect(chk.problems).toHaveLength(0);
      expect(chk.recomputedStatus).toBe('compliant');
      expect(chk.qualificationPass).toBe(true);
      expect(Math.abs(chk.storedMax - chk.recomputedMax)).toBeLessThan(1e-9);
    }
    // 文档上挂了核验结论
    expect(res.doc.importVerification).not.toBeNull();
  });

  it('篡改候选杆长后重算状态与存档不符，核验报告记录问题', () => {
    const doc = createPresetDocument('standard');
    const raw = JSON.parse(exportDocumentJson(doc)) as LabDocument;
    raw.candidates[0]!.params.r = 0.5; // 明显非法/失配
    const res = importLabDocument(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error('形态合法仍应返回文档');
    expect(res.verification.ok).toBe(false);
    const bad = res.verification.candidateChecks.find((c) => c.candidateId === raw.candidates[0]!.id)!;
    expect(bad.problems.some((p) => p.includes('状态不一致') || p.includes('不一致'))).toBe(true);
    // 被篡改的候选状态仍按存档保留显示（不被静默改写）
    const restored = res.doc.candidates.find((c) => c.id === raw.candidates[0]!.id)!;
    expect(restored.params.r).toBe(0.5);
    expect(restored.status).toBe('compliant');
  });

  it('篡改观测标记坐标后，逐点残差重算与存档 max 不符', () => {
    const doc = createPresetDocument('standard');
    const raw = JSON.parse(exportDocumentJson(doc)) as LabDocument;
    raw.obsVersions[0]!.points[4]!.x += 1.5;
    const v = verifyDocument(raw);
    expect(v.ok).toBe(false);
    const allProblems = v.candidateChecks.flatMap((c) => c.problems);
    expect(allProblems.some((p) => p.includes('残差') || p.includes('最大误差'))).toBe(true);
  });

  it('非本格式 JSON 被拒绝', () => {
    expect(importLabDocumentText('{"format":"other"}').ok).toBe(false);
    expect(importLabDocumentText('not json').ok).toBe(false);
  });

  it('确认机构随文档导出并可被复核', () => {
    const doc = createPresetDocument('standard');
    const c = doc.candidates.find((x) => x.criterion === 'huber')!;
    const q = doc.qualifications.find((q) => q.id === c.qualificationId)!;
    doc.confirmed = {
      id: 'mech-test', candidateId: c.id, obsVersionId: c.obsVersionId,
      d: c.specSnapshot.d, sign: c.specSnapshot.sign, params: { ...c.params },
      range: { ...c.thetaRange }, E: c.specSnapshot.E,
      confirmedAt: '2026-12-04T00:00:00.000Z', evidence: q.evidence,
    };
    const res = importLabDocumentText(exportDocumentJson(doc));
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error();
    expect(res.doc.confirmed?.id).toBe('mech-test');
    expect(res.verification.errors).toHaveLength(0);
  });
});
