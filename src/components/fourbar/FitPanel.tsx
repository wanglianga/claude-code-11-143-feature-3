/**
 * 拟合过程与候选面板：
 * - 运行/取消双准则拟合，显示阶段进度与停止信息；
 * - 平方和 vs Huber 对照（同一批观测、同一硬 E、同一符号/界/锁长）；
 * - 选中候选的全部初值、实际尝试段、收敛/停止原因、目标轨迹迷你图；
 * - 每点残差与杆长残差表；历史候选可回看。
 * 不声称全局最优：只称“当前合规候选”。
 */
import { useFourBar } from '../../fourbar/store';
import { fmt, STATUS_CN, CRITERION_CN } from '../../fourbar/format';
import type { FitAttempt, FitCandidate } from '../../fourbar/types';

function Sparkline({ trace }: { trace: Array<[number, number]> }) {
  const W = 150;
  const H = 34;
  const vals = trace.map((t) => t[1]).filter((v) => Number.isFinite(v));
  if (vals.length < 2) return <span className="kv">—</span>;
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || 1;
  const path = trace
    .filter((t) => Number.isFinite(t[1]))
    .map((t, i, arr) => {
      const x = (i / Math.max(1, arr.length - 1)) * W;
      const y = H - 3 - ((t[1] - min) / span) * (H - 8);
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg width={W} height={H} aria-label="目标值收敛轨迹" style={{ display: 'block' }}>
      <path d={path} fill="none" stroke="#4f9cf9" strokeWidth={1.6} />
    </svg>
  );
}

function StatusBadge({ status }: { status: FitCandidate['status'] }) {
  const info = STATUS_CN[status] ?? { text: status, cls: '' };
  return <span className={`badge ${info.cls === 'ok' ? 'tree' : info.cls === 'bad' ? 'back' : 'ext'}`}>{info.text}</span>;
}

function AttemptTable({ attempts }: { attempts: FitAttempt[] }) {
  return (
    <div className="frame-scroll" style={{ maxHeight: 360 }}>
      <table className="motion-table lab-attempt-table">
        <thead>
          <tr><th>尝试阶段</th><th>初值 r/l/q</th><th>初值目标</th><th>迭代/评估</th><th>停止原因</th><th>最优 r/l/q</th><th>轨迹</th></tr>
        </thead>
        <tbody>
          {attempts.map((a) => (
            <tr key={a.id}>
              <td>
                <b>{a.label}</b>
                <div className="path-line">{a.kind}</div>
              </td>
              <td className="mono">{fmt(a.start.r, 3)} / {fmt(a.start.l, 3)} / {fmt(a.start.q, 3)}</td>
              <td className="mono">{fmt(a.startObjective, 5)}</td>
              <td className="mono">{a.iterations} / {a.evaluations}</td>
              <td className="lab-stop-reason">{a.stopReason}</td>
              <td className="mono">{fmt(a.best.r, 4)} / {fmt(a.best.l, 4)} / {fmt(a.best.q, 4)}</td>
              <td><Sparkline trace={a.trace} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ComparisonNote({ sse, huber }: { sse: FitCandidate | null; huber: FitCandidate | null }) {
  if (!sse || !huber) return null;
  const mainBetter = huber.mainMeanResidual < sse.mainMeanResidual;
  const outlierFitsBetter = sse.outlierResidual !== null && huber.outlierResidual !== null &&
    sse.outlierResidual < huber.outlierResidual;
  const atBound = (c: FitCandidate) => {
    const b = c.specSnapshot.bounds;
    const hit = (v: number, lo: number, hi: number) => Math.abs(v - lo) < 1e-6 || Math.abs(v - hi) < 1e-6;
    return [
      hit(c.params.r, b.r[0], b.r[1]) ? `r=${fmt(c.params.r, 3)} 贴界` : null,
      hit(c.params.l, b.l[0], b.l[1]) ? `l=${fmt(c.params.l, 3)} 贴界` : null,
      hit(c.params.q, b.q[0], b.q[1]) ? `q=${fmt(c.params.q, 3)} 贴界` : null,
    ].filter(Boolean);
  };
  return (
    <div className="status-line free" style={{ alignItems: 'flex-start' }}>
      <div>
        <b>准则影响对照（两路都保留全部 {sse.pointCount} 点、同一硬 E={fmt(sse.specSnapshot.E, 2)}）：</b>
        <ul className="lab-note-list">
          <li>主体 8 点平均误差：SSE <b className="mono">{fmt(sse.mainMeanResidual, 5)}</b>，Huber <b className="mono">{fmt(huber.mainMeanResidual, 5)}</b>
            → {mainBetter ? 'Huber 更少被偏点带偏，主体拟合更稳' : '本次 SSE 主体误差更小'}。</li>
          <li>第 9 偏点误差：SSE <b className="mono">{fmt(sse.outlierResidual, 5)}</b>，Huber <b className="mono">{fmt(huber.outlierResidual, 5)}</b>
            → {outlierFitsBetter ? '平方和为压低该点残差会移动杆长；Huber 对 e&gt;δ 的偏点只用线性惩罚，不无限迁就' : '两路对偏点的取舍见数值'}。</li>
          <li>杆长估计：SSE {fmtParamsShort(sse.params)} {atBound(sse).length ? `（${atBound(sse).join('、')}）` : ''}；
            Huber {fmtParamsShort(huber.params)} {atBound(huber).length ? `（${atBound(huber).join('、')}）` : ''}。
            偏点的杠杆会把 SSE 解推向界；δ={fmt(huber.huberDelta, 3)} 声明了 Huber 转折阈值。</li>
          <li>两路候选均须再过逐点硬 E 与整角区解析资格；确认只认当前合规候选，不把源真参数当答案注入。</li>
        </ul>
      </div>
    </div>
  );
}

function fmtParamsShort(p: FitCandidate['params']): string {
  return `r=${fmt(p.r, 4)}, l=${fmt(p.l, 4)}, q=${fmt(p.q, 4)}`;
}

export function FitPanel() {
  const { state, requestFit, cancelFit, selectCandidate } = useFourBar();
  const { doc, job } = state;
  const current = doc.candidates.filter((c) => c.obsVersionId === doc.currentObsId && !c.historical);
  const sse = current.find((c) => c.criterion === 'sse') ?? null;
  const huber = current.find((c) => c.criterion === 'huber') ?? null;
  const selected = doc.candidates.find((c) => c.id === doc.selectedCandidateId) ?? current[0] ?? null;
  const history = doc.candidates.filter((c) => c.historical || c.obsVersionId !== doc.currentObsId);
  const running = job.status === 'running';

  return (
    <div className="panel">
      <h2>④ 数值拟合（多初值网格 + 带界 Nelder-Mead + 抛光；显示全部尝试）</h2>

      <div className="sim-controls">
        <button className="primary" onClick={requestFit} disabled={running}>
          {running ? '拟合中…' : '运行双准则拟合（SSE + Huber）'}
        </button>
        <button className="danger" onClick={cancelFit} disabled={!running}>取消拟合</button>
        <span className="kv">任务令牌 #{job.token} · 状态：<b>{job.status}</b></span>
      </div>
      {running && (
        <div style={{ marginTop: 8 }}>
          <div className="lab-progress"><div style={{ width: `${Math.round(job.progress * 100)}%` }} /></div>
          <div className="path-line" style={{ marginTop: 4 }}>{job.phase}：{job.message}</div>
        </div>
      )}
      {!running && job.message && <div className="path-line" style={{ marginTop: 6 }}>{job.message}</div>}
      <div className="meta kv" style={{ margin: '6px 0' }}>
        求解可数值进行；未做全局最优证明，通过硬 E 与连续资格的结果只称“当前合规候选”；
        一次局部收敛/失败不等于机构不存在，可改初值与输入后重试（系统会保留全部尝试记录）。
      </div>

      <h3>两路准则对照（点击行查看候选详情）</h3>
      <div className="frame-scroll">
        <table className="motion-table lab-compare-table">
          <thead>
            <tr>
              <th>准则</th><th>r / l / q</th><th>目标值</th><th>max e</th>
              <th>主体8 max / mean</th><th>第9点 e</th><th>资格</th><th>状态</th><th></th>
            </tr>
          </thead>
          <tbody>
            {[sse, huber].map((c) => c && (
              <tr
                key={c.id}
                className={selected?.id === c.id ? 'lab-row-selected' : ''}
                onClick={() => selectCandidate(c.id)}
                style={{ cursor: 'pointer' }}
              >
                <td><b>{CRITERION_CN[c.criterion]}</b>{c.criterion === 'huber' && <div className="path-line">δ={fmt(c.huberDelta, 3)}</div>}</td>
                <td className="mono">{fmt(c.params.r, 3)}<br />{fmt(c.params.l, 3)} / {fmt(c.params.q, 3)}</td>
                <td className="mono">{fmt(c.objective, 5)}</td>
                <td className="mono" style={{ color: c.compliantByE ? 'var(--ok)' : 'var(--bad)' }}>{fmt(c.maxResidual, 4)}</td>
                <td className="mono">{fmt(c.mainMaxResidual, 4)} / {fmt(c.mainMeanResidual, 4)}</td>
                <td className="mono">{c.outlierResidual === null ? '—' : fmt(c.outlierResidual, 4)}</td>
                <td>{(() => {
                  const q = doc.qualifications.find((q) => q.id === c.qualificationId);
                  return q?.evidence.pass ? <span className="badge tree">通过</span> : <span className="badge back">未过/未核</span>;
                })()}</td>
                <td><StatusBadge status={c.status} /></td>
                <td><button className="tiny" onClick={(e) => { e.stopPropagation(); selectCandidate(c.id); }}>查看</button></td>
              </tr>
            ))}
            {!sse && !huber && (
              <tr><td colSpan={9} className="kv">当前观测版本还没有候选，点击上方“运行双准则拟合”。</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <ComparisonNote sse={sse} huber={huber} />

      {selected && (
        <>
          <h3>候选详情：{CRITERION_CN[selected.criterion]} · <StatusBadge status={selected.status} /></h3>
          <div className="row">
            <span className="kv">参数 <b className="mono">{fmtParamsShort(selected.params)}</b></span>
            <span className="kv">用时 {selected.elapsedMs} ms</span>
            <span className="kv">{selected.createdAt}</span>
            {selected.historical && <span className="badge ext">历史候选（基于旧观测/规格，不可确认）</span>}
          </div>
          <div className="conflict-item" style={{ borderLeftColor: selected.status === 'compliant' ? 'var(--ok)' : 'var(--warn)', background: selected.status === 'compliant' ? 'rgba(63,185,107,0.08)' : 'rgba(224,164,49,0.08)' }}>
            {selected.stopReason}
          </div>

          <h3>初值、实际尝试与停止原因（{selected.attempts.length} 段）</h3>
          <AttemptTable attempts={selected.attempts} />

          <h3>每点残差与杆长残差（全部观测保留）</h3>
          <div className="frame-scroll" style={{ maxHeight: 320 }}>
            <table className="motion-table">
              <thead>
                <tr>
                  <th>点</th><th>θ</th><th>观测 C</th><th>B</th><th>C*（分支根）</th>
                  <th>e</th><th>Δl</th><th>Δq</th><th>cross 符号</th><th>圆状态</th>
                </tr>
              </thead>
              <tbody>
                {selected.perPoint.map((r, i) => (
                  <tr key={r.pointId} style={Number.isFinite(r.residual) && r.residual > selected.specSnapshot.E + 1e-12 ? { background: 'rgba(229,83,75,0.08)' } : undefined}>
                    <td>{i + 1}{r.role === 'outlier' ? ' ⚠' : ''}</td>
                    <td className="mono">{fmt(r.theta, 3)}</td>
                    <td className="mono">({fmt(r.observed.x, 3)}, {fmt(r.observed.y, 3)})</td>
                    <td className="mono">({fmt(r.B.x, 3)}, {fmt(r.B.y, 3)})</td>
                    <td className="mono">{r.Cstar ? `(${fmt(r.Cstar.x, 3)}, ${fmt(r.Cstar.y, 3)})` : '不可解'}</td>
                    <td className="mono" style={{ color: !Number.isFinite(r.residual) || r.residual > selected.specSnapshot.E + 1e-12 ? 'var(--bad)' : 'var(--ok)' }}>
                      {fmt(r.residual, 5)}
                    </td>
                    <td className="mono">{fmtSignedShort(r.linkLResidual)}</td>
                    <td className="mono">{fmtSignedShort(r.linkQResidual)}</td>
                    <td className="mono">{Number.isFinite(r.crossValue) ? (Math.sign(r.crossValue) === selected.specSnapshot.sign ? '✓ 同支' : '✗ 异支') : '—'}</td>
                    <td>{r.rootState}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {history.length > 0 && (
        <>
          <h3>历史候选（拖点/改规格后旧候选自动标历史，保留可查）</h3>
          <div className="lab-history-list">
            {history.slice().reverse().map((c) => (
              <div key={c.id} className={`entity ${selected?.id === c.id ? 'selected' : ''}`}>
                <div className="head">
                  <span>
                    <b>{CRITERION_CN[c.criterion]}</b> <span className="mono">{fmtParamsShort(c.params)}</span>
                  </span>
                  <span>
                    <StatusBadge status={c.status} />
                    <button className="tiny" style={{ marginLeft: 6 }} onClick={() => selectCandidate(c.id)}>回看</button>
                  </span>
                </div>
                <div className="meta">
                  观测版本 {c.obsVersionId.slice(0, 22)}… · max e={fmt(c.maxResidual, 4)} · {c.createdAt}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function fmtSignedShort(v: number): string {
  return Number.isFinite(v) ? `${v >= 0 ? '+' : ''}${v.toFixed(4)}` : '∞';
}
