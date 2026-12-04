/**
 * 连续可动资格面板：展示所选候选在观测首尾整个角区上的解析边界证据
 * （a 的解析极值、内外切裕度、最小交点高、解析相切角、稠密符号佐证），
 * 并在候选通过逐点硬 E + 解析资格且属于当前观测版本时提供“确认生成独立机构”。
 */
import { useFourBar } from '../../fourbar/store';
import { fmt } from '../../fourbar/format';

export function QualificationPanel4() {
  const { state, confirmCandidate } = useFourBar();
  const doc = state.doc;
  const candidate = doc.candidates.find((c) => c.id === doc.selectedCandidateId) ?? null;
  const qual = candidate ? doc.qualifications.find((q) => q.id === candidate.qualificationId) ?? null : null;
  const ev = qual?.evidence ?? null;

  const isCurrent = !!candidate && candidate.obsVersionId === doc.currentObsId && !candidate.historical;
  const canConfirm = !!candidate && isCurrent && candidate.status === 'compliant' && !!ev?.pass;
  const alreadyConfirmedOf = doc.confirmed && candidate && doc.confirmed.candidateId === candidate.id;

  return (
    <div className="panel">
      <h2>⑤ 连续角区可动资格（解析边界，不靠采样碰运气）</h2>

      {!candidate && <div className="status-line free">未选择候选。</div>}
      {candidate && !ev && (
        <div className="status-line bad">
          该候选缺少资格记录（可能来自旧档或被取消的任务）：无法确认；请对当前版本重新拟合。
        </div>
      )}

      {ev && (
        <>
          <div className={`status-line ${ev.pass ? 'ok' : 'bad'}`}>
            {ev.pass
              ? `✓ 角区 [${fmt(ev.thetaLo, 3)}, ${fmt(ev.thetaHi, 3)}] 全程可装配、无相切/死点，装配符号恒定`
              : '✗ 连续角区资格不通过：相切/重合/不相交或符号不能保持，该候选不得确认'}
          </div>
          <table className="motion-table">
            <tbody>
              <tr><th>a(θ)=|D−B| 最小</th><td className="mono">{fmt(ev.aMin, 5)}（角 {ev.aMinTheta.map((t) => fmt(t, 4)).join(', ')}）</td></tr>
              <tr><th>a(θ) 最大</th><td className="mono">{fmt(ev.aMax, 5)}（角 {ev.aMaxTheta.map((t) => fmt(t, 4)).join(', ')}）</td></tr>
              <tr><th>外切裕度 (l+q)−aMax</th><td className="mono" style={{ color: ev.outerMargin > 1e-8 ? 'var(--ok)' : 'var(--bad)' }}>{fmt(ev.outerMargin, 6)}</td></tr>
              <tr><th>内切裕度 aMin−|l−q|</th><td className="mono" style={{ color: ev.innerMargin > 1e-8 ? 'var(--ok)' : 'var(--bad)' }}>{fmt(ev.innerMargin, 6)}</td></tr>
              <tr><th>最小交点半高 h_min</th><td className="mono">{fmt(ev.minHeight, 6)}</td></tr>
              <tr><th>解析相切角</th><td className="mono">{ev.tangentThetas.length ? ev.tangentThetas.map((t) => fmt(t, 6)).join('、') : '区间内无'}</td></tr>
              <tr><th>B/D 重合</th><td>{ev.centerCoincident ? '是（退化）' : '否'}</td></tr>
              <tr><th>稠密符号佐证</th><td className="mono">{ev.denseSamples} 点 · min|cross|={fmt(ev.denseMinAbsCross, 4)} · {ev.denseSignOk ? '全程同号 ✓' : '符号翻转 ✗'}</td></tr>
            </tbody>
          </table>
          <div className="lab-evidence-reasons">
            {ev.reasons.map((r, i) => <div key={i} className="path-line">· {r}</div>)}
          </div>
          <div className="meta kv" style={{ marginTop: 6 }}>
            判据：a²(θ)=d²+r²−2dr cosθ 的极值只在端点与 θ=kπ；严格三角形不等式
            |l−q|&lt;a(θ)&lt;l+q 对整段成立才放行。两圆相切、重合或不相交一律不进入确认运动。
          </div>
        </>
      )}

      <div className="row" style={{ marginTop: 10 }}>
        <button className="primary" disabled={!canConfirm || !!alreadyConfirmedOf} onClick={() => candidate && confirmCandidate(candidate.id)}>
          {doc.confirmed
            ? alreadyConfirmedOf
              ? '✓ 该候选已确认为独立机构'
              : '确认当前候选（替换已确认机构）'
            : '确认候选，生成独立可播放机构'}
        </button>
      </div>
      {candidate && !isCurrent && (
        <div className="status-line bad" style={{ marginTop: 8 }}>
          当前查看的是历史候选（基于旧观测版本或旧规格）；拖点/改参后旧候选已标历史，不能用于确认。
        </div>
      )}
      {candidate && isCurrent && candidate.status !== 'compliant' && (
        <div className="status-line bad" style={{ marginTop: 8 }}>
          未完成：候选状态为「{candidate.status}」（max e={fmt(candidate.maxResidual, 4)}，硬 E={fmt(candidate.specSnapshot.E, 2)}）。
          系统不会改 d、删标记或挪观测角来凑通过；可拖回标记、调整声明的界/E/δ 后重新拟合，或载入强拖点案例观察失败态。
        </div>
      )}
    </div>
  );
}
