/**
 * 四杆轨迹标定室页面：三栏布局 + 并排双画布。
 * 左＝输入与观测版本；中＝原描点可拖视图 / 候选机构真实轨迹视图 / 时刻检视 / 拟合过程；
 * 右＝连续资格证据 / 确认 / 独立播放器。
 * 由 App 的模式开关进入（FourBarProvider 在本组件外层）。
 */
import { useEffect, useMemo, useState } from 'react';
import { useFourBar } from '../fourbar/store';
import { TraceCanvas, CandidateCanvas } from './fourbar/LabCanvas';
import { SetupPanel } from './fourbar/SetupPanel';
import { ObservationPanel } from './fourbar/ObservationPanel';
import { InspectPanel } from './fourbar/InspectPanel';
import { FitPanel } from './fourbar/FitPanel';
import { QualificationPanel4 } from './fourbar/QualificationPanel4';
import { PlayerPanel } from './fourbar/PlayerPanel';
import { ImportModal } from './fourbar/ImportModal';

export function FourBarLab({ onExit }: { onExit?: () => void }) {
  const api = useFourBar();
  const { state } = api;
  const doc = state.doc;
  const version = doc.obsVersions.find((v) => v.id === doc.currentObsId) ?? doc.obsVersions[0]!;
  const selectedCandidate = doc.candidates.find((c) => c.id === doc.selectedCandidateId) ?? null;
  const selectedEvidence = selectedCandidate
    ? doc.qualifications.find((q) => q.id === selectedCandidate.qualificationId)?.evidence ?? null
    : null;

  const [inspectTheta, setInspectTheta] = useState<number>(
    version.points[Math.min(4, version.points.length - 1)]?.theta ?? version.points[0]!.theta,
  );
  const [showVerify, setShowVerify] = useState<boolean>(Boolean(doc.importVerification));

  // 点选观测行/画布点时，把检视时刻同步到该观测角。
  useEffect(() => {
    const pt = version.points.find((p) => p.id === doc.selectedPointId);
    if (pt) setInspectTheta(pt.theta);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.selectedPointId, doc.currentObsId]);

  useEffect(() => {
    if (doc.importVerification) setShowVerify(true);
  }, [doc.importVerification]);

  const residualByPoint = useMemo(() => {
    if (!selectedCandidate || selectedCandidate.obsVersionId !== version.id) return undefined;
    return new Map(selectedCandidate.perPoint.map((r) => [r.pointId, r.residual]));
  }, [selectedCandidate, version.id]);

  const currentCandidates = doc.candidates.filter(
    (c) => c.obsVersionId === doc.currentObsId && !c.historical,
  );
  const hasCompliant = currentCandidates.some((c) => c.status === 'compliant');
  const fitRunning = state.job.status === 'running';

  return (
    <div className="fourbar-lab">
      <header className="app-header">
        <h1>四杆轨迹标定室</h1>
        <span className="sub">
          从旧动画描点标定 r/l/q · 固定铰 A=(0,0)、D=(d,0) · 固定装配支 · 解析连续区间资格 · 不依赖行星/凸轮
        </span>
        <span className="grow" />
        {doc.importVerification && (
          <button className="tiny" onClick={() => setShowVerify(true)}>核验报告（{doc.importVerification.candidateChecks.length} 候选）</button>
        )}
        <button className="tiny" onClick={api.reverify}>重新核验当前文档</button>
        <button className="tiny" onClick={api.exportDoc}>导出 JSON</button>
        {onExit && <button className="tiny" onClick={onExit}>← 返回齿轮编排台</button>}
      </header>

      {!state.hydrated && (
        <div style={{ padding: 24, color: '#8b98a8' }}>正在从 IndexedDB 恢复标定文档…</div>
      )}

      {state.hydrated && currentCandidates.length > 0 && !hasCompliant && !fitRunning && (
        <div className="lab-incomplete-banner">
          ⚠ 未完成状态：当前观测版本的 {currentCandidates.length} 个候选均未通过「逐点硬 E={doc.spec.E}
          ＋杆长界＋整角区解析资格」。系统不会改 d、删标记或挪动观测角；请拖回误拖标记、调整声明的界/E/δ
          后重新拟合，或载入“强拖点失败案例”复现该状态。
        </div>
      )}

      <div className="lab-layout">
        <div className="lab-col">
          <SetupPanel />
          <ObservationPanel onPickPoint={(id, theta) => { api.selectPoint(id); setInspectTheta(theta); }} />
        </div>

        <div className="lab-col lab-col-center">
          <div className="lab-dual">
            <div className="panel lab-canvas-panel">
              <h2>原描点视图（标记可拖拽 · 左＝旧动画描出的 C）</h2>
              <TraceCanvas
                version={version}
                spec={doc.spec}
                residualByPoint={residualByPoint}
                selectedPointId={doc.selectedPointId}
                onSelectPoint={api.selectPoint}
                onDragCommit={api.commitDrag}
              />
              <div className="disclaimer">
                编号为观测顺序；琥珀色为原始描点，绿/红按所选候选的逐点误差相对硬 E 着色。
                虚线只是描点次序辅助线，<b>不是</b>机构运动轨迹；拖拽任一标记松手即生成新观测版本，
                旧候选自动标历史并触发双准则重拟合。
              </div>
            </div>
            <div className="panel lab-canvas-panel">
              <h2>候选机构视图（右＝真实四杆解析运动 · 点击描点选时刻）</h2>
              <CandidateCanvas
                candidate={selectedCandidate}
                evidence={selectedEvidence}
                inspectTheta={inspectTheta}
                onPickPoint={(id, theta) => { api.selectPoint(id); setInspectTheta(theta); }}
              />
              <div className="disclaimer">
                蓝线是候选参数在整个 θ 角区上由两圆交根按<b>同一声明符号</b>算出的真实 C(θ) 轨迹（260 点密采样），
                不是观测点直线连接；虚线圆为该时刻以 B、D 为心的 l、q 两圆，菱形为两个交根。
              </div>
            </div>
          </div>

          <InspectPanel theta={inspectTheta} onTheta={setInspectTheta} />
          <FitPanel />
        </div>

        <div className="lab-col">
          <QualificationPanel4 />
          <PlayerPanel />
        </div>
      </div>

      {showVerify && doc.importVerification && (
        <ImportModal verification={doc.importVerification} onClose={() => setShowVerify(false)} />
      )}
    </div>
  );
}
