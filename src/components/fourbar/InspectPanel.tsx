/**
 * 时刻检视面板：选择/拖动一个驱动角时刻，查看候选机构在该 θ 下的
 * B、两个圆交根 C₊/C₋、声明装配符号与叉积、逐点拟合误差和杆长残差。
 */
import { useFourBar } from '../../fourbar/store';
import { circleIntersections, cross, crankB, fixedD, predictC } from '../../fourbar/geometry';
import { fmt, fmtSigned } from '../../fourbar/format';

export function InspectPanel({ theta, onTheta }: { theta: number; onTheta: (t: number) => void }) {
  const { state, selectPoint } = useFourBar();
  const doc = state.doc;
  const version = doc.obsVersions.find((v) => v.id === doc.currentObsId) ?? doc.obsVersions[0];
  const candidate = doc.candidates.find((c) => c.id === doc.selectedCandidateId) ?? null;

  if (!version) return null;
  const lo = version.points[0]?.theta ?? 0;
  const hi = version.points.at(-1)?.theta ?? 1;

  if (!candidate) {
    return (
      <div className="panel">
        <h2>③ 时刻检视（B / 两圆候选 / 装配符号 / 杆长残差）</h2>
        <div className="status-line free">尚无候选，先运行拟合或从历史候选中选择一个。</div>
      </div>
    );
  }

  const spec = candidate.specSnapshot;
  const p = candidate.params;
  const B = crankB(theta, p.r);
  const D = fixedD(spec.d);
  const roots = circleIntersections(B, D, p.l, p.q);
  const pred = predictC(theta, p, spec.d, spec.sign);
  const cStar = pred.ok ? pred.c : null;
  const crossStar = cStar ? cross({ x: D.x - B.x, y: D.y - B.y }, { x: cStar.x - B.x, y: cStar.y - B.y }) : NaN;
  const atPoint = candidate.perPoint.find((r) => Math.abs(r.theta - theta) < 1e-9) ?? null;
  const activePoint = version.points.find((pt) => Math.abs(pt.theta - theta) < 1e-9) ?? null;

  return (
    <div className="panel">
      <h2>③ 时刻检视：θ={fmt(theta, 4)}（点选观测时刻或拖动滑块）</h2>

      <div className="lab-time-chips">
        {version.points.map((pt, i) => (
          <button
            key={pt.id}
            className={Math.abs(theta - pt.theta) < 1e-9 ? 'active' : ''}
            onClick={() => {
              selectPoint(pt.id);
              onTheta(pt.theta);
            }}
            title={pt.note ?? `第 ${i + 1} 个观测`}
          >
            {i + 1}·{fmt(pt.theta, 2)}
            {pt.role === 'outlier' ? ' ⚠' : ''}
          </button>
        ))}
      </div>
      <input
        type="range"
        min={lo}
        max={hi}
        step={(hi - lo) / 1000}
        value={theta}
        onChange={(e) => onTheta(Number(e.target.value))}
        aria-label="检视时刻 θ"
        className="lab-range"
      />

      <div className="lab-inspect-grid">
        <div className="entity">
          <div className="head"><b>曲柄铰 B = r(cosθ, sinθ)</b></div>
          <div className="meta mono">
            θ={fmt(theta, 5)} · r={fmt(p.r, 4)}<br />
            B=({fmt(B.x, 4)}, {fmt(B.y, 4)})<br />
            A=(0,0)，D=({fmt(spec.d, 3)}, 0)
          </div>
        </div>

        <div className="entity">
          <div className="head"><b>两圆候选（心 B 半径 l={fmt(p.l, 3)}；心 D 半径 q={fmt(p.q, 3)}）</b></div>
          <div className="meta mono">
            几何状态：{roots.state}<br />
            C₊（cross(D−B,C−B)&gt;0）= {roots.cPlus ? `(${fmt(roots.cPlus.x, 4)}, ${fmt(roots.cPlus.y, 4)})` : '—'}<br />
            C₋（cross&lt;0）= {roots.cMinus ? `(${fmt(roots.cMinus.x, 4)}, ${fmt(roots.cMinus.y, 4)})` : '—'}
          </div>
        </div>

        <div className="entity">
          <div className="head"><b>装配符号（全程同一支）</b></div>
          <div className="meta">
            用户声明 sign = <b style={{ color: spec.sign > 0 ? 'var(--ok)' : 'var(--warn)' }}>{spec.sign > 0 ? '+1（正支 C₊）' : '−1（负支 C₋）'}</b><br />
            候选 C* 实际 cross = <span className="mono">{fmtSigned(crossStar, 4)}</span>
            {Number.isFinite(crossStar) && Math.sign(crossStar) === spec.sign
              ? ' ✓ 与声明一致'
              : ' ✗ 符号不一致/退化'}<br />
            {atPoint && <>该观测描点自身 cross = <span className="mono">{fmtSigned(atPoint.observedCrossValue, 3)}</span></>}
          </div>
        </div>

        <div className="entity">
          <div className="head"><b>杆长与拟合残差</b></div>
          <div className="meta mono">
            {cStar && <>候选几何 |C*−B|−l = {fmtSigned(Math.hypot(cStar.x - B.x, cStar.y - B.y) - p.l, 2)}（应≈0）<br /></>}
            {cStar && <>候选几何 |C*−D|−q = {fmtSigned(Math.hypot(cStar.x - spec.d, cStar.y) - p.q, 2)}（应≈0）<br /></>}
            {atPoint ? (
              <>
                观测 C=({fmt(atPoint.observed.x, 4)}, {fmt(atPoint.observed.y, 4)})<br />
                拟合误差 e=|C*−C_obs|=<b style={{ color: atPoint.residual > spec.E ? 'var(--bad)' : 'var(--ok)' }}>{fmt(atPoint.residual, 5)}</b> / E={fmt(spec.E, 2)}<br />
                描点杆长残差 Δl=|C_obs−B|−l={fmtSigned(atPoint.linkLResidual, 4)}<br />
                描点杆长残差 Δq=|C_obs−D|−q={fmtSigned(atPoint.linkQResidual, 4)}
              </>
            ) : (
              <span className="kv">滑块时刻不是观测角：仅显示机构几何，无逐点误差。</span>
            )}
          </div>
        </div>
      </div>
      {activePoint?.note && <div className="path-line" style={{ marginTop: 6 }}>标记说明：{activePoint.note}</div>}
    </div>
  );
}
