/**
 * 标定室文档：创建预设文档、导出 JSON、重读并独立核验。
 *
 * 核验不是信任存档结论：导入时对每个候选按其 specSnapshot 与关联观测版本
 * 重新计算逐点误差、重新跑解析连续角区资格，并与存档状态对照；
 * 拟合失败/被拒/未核区间全部保留并显式列出，绝不隐去。
 */
import { analyzeInterval, classifyCandidate, evaluateAll } from './geometry';
import { bindBundleToVersion, runFitBundle } from './fit';
import {
  buildPresetVersion,
  cloneSpec,
  DEFAULT_SPEC,
  labUid,
  PRESET_CREATED_AT,
  type PresetKind,
} from './presets';
import type {
  ImportVerification,
  LabDocument,
  ObservationVersion,
} from './types';

export const DOC_FORMAT = 'fourbar-calibration/v1';

/** 构造一份带双准则候选与资格记录的预设文档（拟合同步完成，首屏即可对照）。 */
export function createPresetDocument(kind: PresetKind = 'standard', now: string = PRESET_CREATED_AT): LabDocument {
  const spec = cloneSpec(DEFAULT_SPEC);
  const version = buildPresetVersion(kind, now);
  const bundle = bindBundleToVersion(runFitBundle(spec, version.points, {}, now), version.id);
  const doc: LabDocument = {
    format: DOC_FORMAT,
    app: 'four-bar-trajectory-lab',
    createdAt: now,
    spec,
    obsVersions: [version],
    currentObsId: version.id,
    candidates: [bundle.sse, bundle.huber],
    qualifications: bundle.qualifications,
    confirmed: null,
    selectedCandidateId: bundle.sse.id,
    selectedPointId: 'obs-p9',
    importVerification: null,
  };
  return doc;
}

export function exportDocumentJson(doc: LabDocument): string {
  return JSON.stringify(doc, null, 2);
}

/** 对文档做独立重算核验（导入与“重新核验”按钮共用）。 */
export function verifyDocument(doc: LabDocument, importedAt: string = new Date().toISOString()): ImportVerification {
  const errors: string[] = [];
  const candidateChecks: ImportVerification['candidateChecks'] = [];
  const unverifiedIntervals: string[] = [];

  if (doc.format !== DOC_FORMAT) errors.push(`格式标识不符：期望 ${DOC_FORMAT}，实际 ${String((doc as { format?: unknown }).format)}`);
  if (!Array.isArray(doc.obsVersions) || doc.obsVersions.length === 0) errors.push('缺少观测版本数组或为空');
  if (!Array.isArray(doc.candidates)) errors.push('缺少候选数组');

  const versionMap = new Map<string, ObservationVersion>();
  for (const v of doc.obsVersions ?? []) {
    if (!v || typeof v.id !== 'string' || !Array.isArray(v.points)) {
      errors.push('存在形态非法的观测版本');
      continue;
    }
    const thetas = v.points.map((p) => p.theta);
    for (let i = 1; i < thetas.length; i += 1) {
      if (!(thetas[i]! > thetas[i - 1]!)) {
        errors.push(`观测版本 ${v.id} 的驱动角不是有限严格递增序列（第 ${i + 1} 点）`);
        break;
      }
    }
    for (const p of v.points) {
      if (![p.theta, p.x, p.y].every((n) => Number.isFinite(n))) {
        errors.push(`观测版本 ${v.id} 的点 ${p.id} 含非有限坐标/角度`);
      }
    }
    versionMap.set(v.id, v);
  }

  const qualMap = new Map(doc.qualifications?.map((q) => [q.id, q]) ?? []);

  for (const c of doc.candidates ?? []) {
    const problems: string[] = [];
    const version = versionMap.get(c.obsVersionId);
    if (!version) {
      problems.push(`关联观测版本 ${c.obsVersionId} 不存在`);
      candidateChecks.push({
        candidateId: c.id, criterion: c.criterion, obsVersionId: c.obsVersionId,
        storedMax: c.maxResidual, recomputedMax: NaN, maxMismatch: NaN,
        storedStatus: c.status, recomputedStatus: 'failed', qualificationPass: null, problems,
      });
      unverifiedIntervals.push(`候选 ${c.id}：观测版本缺失，整角区无法核验`);
      continue;
    }
    const spec = c.specSnapshot ?? doc.spec;
    if (!spec || typeof spec.d !== 'number') {
      problems.push('候选缺少 specSnapshot 且文档 spec 不可用');
      unverifiedIntervals.push(`候选 ${c.id}：缺少规格快照`);
      continue;
    }

    // 独立重算每点误差（不读候选里的 perPoint 结论）
    const recomputed = evaluateAll(version.points, spec, c.params);
    const recomputedMax = recomputed.maxResidual;
    const maxMismatch = Number.isFinite(recomputedMax) && Number.isFinite(c.maxResidual)
      ? Math.abs(recomputedMax - c.maxResidual)
      : NaN;
    if (Number.isFinite(maxMismatch) && maxMismatch > 1e-6) {
      problems.push(`存档最大误差 ${c.maxResidual.toFixed(6)} 与独立重算 ${recomputedMax.toFixed(6)} 不一致（Δ=${maxMismatch.toExponential(2)}）`);
    }
    // 逐点对照存档残差
    for (const stored of c.perPoint ?? []) {
      const fresh = recomputed.residuals.find((r) => r.pointId === stored.pointId);
      if (!fresh) { problems.push(`存档残差缺少点 ${stored.pointId} 的重算结果`); continue; }
      const a = Number.isFinite(stored.residual) ? stored.residual : Infinity;
      const b = fresh.residual;
      if (Number.isFinite(a) !== Number.isFinite(b) || (Number.isFinite(a) && Math.abs(a - b) > 1e-6)) {
        problems.push(`点 ${stored.pointId} 残差存档 ${String(stored.residual)} ≠ 重算 ${String(b)}`);
      }
    }

    // 独立重算整角区解析资格
    let qualificationPass: boolean | null = null;
    const range = c.thetaRange ?? { lo: version.points[0]?.theta ?? 0, hi: version.points.at(-1)?.theta ?? 0 };
    const evidence = analyzeInterval(spec.d, c.params, spec.sign, range.lo, range.hi);
    qualificationPass = evidence.pass;
    const storedQual = c.qualificationId ? qualMap.get(c.qualificationId) : undefined;
    if (!c.qualificationId || !storedQual) {
      unverifiedIntervals.push(`候选 ${c.id}（${c.criterion}）：缺少资格记录，整角区为本次补核结果`);
    } else if (storedQual.evidence.pass !== evidence.pass) {
      problems.push(`资格结论不一致：存档 ${storedQual.evidence.pass ? '通过' : '不通过'}，重算 ${evidence.pass ? '通过' : '不通过'}`);
    }
    if (!evidence.pass) problems.push(`整角区资格重算不通过：${evidence.reasons.filter((r) => r.startsWith('区间') || r.includes('裕度') || r.includes('相切') || r.includes('重合')).join('；') || '见证据'}`);

    const recomputedStatus = classifyCandidate(recomputedMax, recomputed.geometryFailures, evidence, spec.E);
    if (recomputedStatus !== c.status) {
      problems.push(`状态不一致：存档 ${c.status}，按硬 E=${spec.E} 与资格重算为 ${recomputedStatus}`);
    }
    candidateChecks.push({
      candidateId: c.id,
      criterion: c.criterion,
      obsVersionId: c.obsVersionId,
      storedMax: c.maxResidual,
      recomputedMax,
      maxMismatch,
      storedStatus: c.status,
      recomputedStatus,
      qualificationPass,
      problems,
    });
  }

  if (doc.confirmed) {
    const cm = doc.confirmed;
    const evidence = analyzeInterval(cm.d, cm.params, cm.sign, cm.range.lo, cm.range.hi);
    if (!evidence.pass) errors.push(`已确认机构 ${cm.id} 的连续区间重算不通过：${evidence.reasons.join('；')}`);
    const cand = doc.candidates?.find((c) => c.id === cm.candidateId);
    if (!cand) errors.push(`已确认机构引用的候选 ${cm.candidateId} 不存在`);
  }

  return {
    importedAt,
    ok: errors.length === 0 && candidateChecks.every((c) => c.problems.length === 0),
    errors,
    candidateChecks,
    unverifiedIntervals,
  };
}

export type ImportResult =
  | { ok: true; doc: LabDocument; verification: ImportVerification }
  | { ok: false; errors: string[] };

/**
 * 读入 JSON 文本：形态校验 → 还原文档 → 独立核验。
 * 无论核验是否有问题，只要文档形态可用就返回 doc（失败候选/未核区间原样保留），
 * 由界面展示核验报告；只有根本不是本格式文档时才返回 ok:false。
 */
export function importLabDocumentText(text: string, fileName?: string): ImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`JSON 解析失败：${(e as Error).message}`] };
  }
  return importLabDocument(raw, fileName);
}

export function importLabDocument(raw: unknown, fileName?: string): ImportResult {
  if (typeof raw !== 'object' || raw === null) return { ok: false, errors: ['导出内容不是 JSON 对象'] };
  const d = raw as Partial<LabDocument>;
  if (d.format !== DOC_FORMAT) {
    return { ok: false, errors: [`不是四杆标定室文档（format=${String(d.format)}，期望 ${DOC_FORMAT}）`] };
  }
  if (!d.spec || typeof d.spec.d !== 'number' || !d.spec.bounds || !d.spec.E) {
    return { ok: false, errors: ['文档缺少 spec（d / bounds / E）'] };
  }
  if (!Array.isArray(d.obsVersions) || d.obsVersions.length === 0) {
    return { ok: false, errors: ['文档缺少观测版本'] };
  }
  const doc = raw as LabDocument;
  const verification = verifyDocument(doc);
  verification.fileName = fileName;
  verification.importedAt = new Date().toISOString();
  // 恢复时把核验结论挂到文档上，界面必须展示（不隐去失败/未核）。
  doc.importVerification = verification;
  // 补全可能缺失的 UI 选择字段。
  if (!doc.selectedCandidateId) doc.selectedCandidateId = doc.candidates?.[0]?.id ?? null;
  if (!doc.selectedPointId) doc.selectedPointId = doc.obsVersions[0]!.points.at(-1)?.id ?? null;
  if (!Array.isArray(doc.qualifications)) doc.qualifications = [];
  return { ok: true, doc, verification };
}

/** 生成一个新的空候选 id（供 store 手工触发等场景）。 */
export function newCandidateId(): string {
  return labUid('cand');
}

/** 供 UI 下载 JSON 的浏览器工具。 */
export function downloadJson(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
