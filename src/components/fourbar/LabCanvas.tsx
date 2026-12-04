/**
 * 标定室 SVG 画布（复用齿轮台的暗色 SVG 风格与投影思路）：
 *   - TraceCanvas：原描点视图，标记可拖拽（Pointer Events + 世界坐标反投影），
 *     序号/角色/按候选残差着色，虚线仅表示描点次序，不是运动轨迹；
 *   - CandidateCanvas：候选机构视图，真实解析 C(θ) 密采样轨迹、
 *     指定时刻的两个圆交根、声明符号分支、杆长与逐点误差；
 *   - PlayerCanvas：确认后独立机构的播放画布（参数快照，与候选/描点隔离）。
 * 所有运动曲线都来自几何核的解析分支，绝不用观测间直线代替。
 */
import { useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import {
  circleIntersections,
  predictC,
  sampleTrajectory,
} from '../../fourbar/geometry';
import { fmt } from '../../fourbar/format';
import type {
  CalibSpec,
  ConfirmedMechanism,
  FitCandidate,
  IntervalEvidence,
  ObservationVersion,
  Vec2,
} from '../../fourbar/types';

const INK = {
  grid: '#1a2433',
  ground: '#7db4f5',
  crank: '#7db4f5',
  coupler: '#f0a35e',
  rocker: '#5ec8a8',
  text: '#dce4ee',
  muted: '#8b98a8',
  ok: '#3fb96b',
  bad: '#e5534b',
  warn: '#e0a431',
  trace: '#f0a35e',
  axis: '#33415a',
};

interface SvgView {
  W: number;
  H: number;
  scale: number;
  ox: number;
  oy: number;
  toSvg: (p: Vec2) => { x: number; y: number };
  toWorld: (sx: number, sy: number) => Vec2;
}

function makeView(minX: number, maxX: number, minY: number, maxY: number, W: number, H: number, pad = 46): SvgView {
  const bw = Math.max(1e-6, maxX - minX);
  const bh = Math.max(1e-6, maxY - minY);
  const scale = Math.min((W - 2 * pad) / bw, (H - 2 * pad) / bh);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const ox = W / 2 - cx * scale;
  const oy = H / 2 + cy * scale; // 数学 y 向上 → SVG y 向下
  return {
    W, H, scale, ox, oy,
    toSvg: (p) => ({ x: ox + p.x * scale, y: oy - p.y * scale }),
    toWorld: (sx, sy) => ({ x: (sx - ox) / scale, y: (oy - sy) / scale }),
  };
}

function boundsOf(points: Vec2[], padWorld = 0.7): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  if (!Number.isFinite(minX)) { minX = -1; maxX = 5; minY = -1; maxY = 4; }
  const px = Math.max(padWorld, (maxX - minX) * 0.08);
  const py = Math.max(padWorld, (maxY - minY) * 0.08);
  return { minX: minX - px, maxX: maxX + px, minY: minY - py, maxY: maxY + py };
}

function pointerSvg(svg: SVGSVGElement, e: { clientX: number; clientY: number }): { x: number; y: number } {
  const r = svg.getBoundingClientRect();
  const vb = svg.viewBox.baseVal;
  return {
    x: ((e.clientX - r.left) / r.width) * vb.width,
    y: ((e.clientY - r.top) / r.height) * vb.height,
  };
}

/** 整数网格 + 固定铰 A/D 地面层。 */
function GroundLayer({ view, d, labels = true }: { view: SvgView; d: number; labels?: boolean }) {
  const gridEls: ReactNode[] = [];
  const w0 = view.toWorld(0, 0);
  const w1 = view.toWorld(view.W, view.H);
  const x0 = Math.floor(Math.min(w0.x, w1.x));
  const x1 = Math.ceil(Math.max(w0.x, w1.x));
  const y0 = Math.floor(Math.min(w0.y, w1.y));
  const y1 = Math.ceil(Math.max(w0.y, w1.y));
  for (let x = x0; x <= x1; x += 1) {
    const a = view.toSvg({ x, y: y0 });
    const b = view.toSvg({ x, y: y1 });
    gridEls.push(<line key={`gx${x}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={INK.grid} strokeWidth={1} />);
  }
  for (let y = y0; y <= y1; y += 1) {
    const a = view.toSvg({ x: x0, y });
    const b = view.toSvg({ x: x1, y });
    gridEls.push(<line key={`gy${y}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={INK.grid} strokeWidth={1} />);
  }
  const A = view.toSvg({ x: 0, y: 0 });
  const D = view.toSvg({ x: d, y: 0 });
  const dimY = A.y + 26;
  return (
    <g>
      {gridEls}
      <line x1={A.x} y1={A.y} x2={D.x} y2={D.y} stroke={INK.ground} strokeWidth={5} strokeLinecap="round" opacity={0.55} />
      {/* 尺寸标注 d */}
      <line x1={A.x} y1={dimY} x2={D.x} y2={dimY} stroke={INK.muted} strokeWidth={1} markerStart="url(#lab-arrow-l)" markerEnd="url(#lab-arrow-r)" />
      <text x={(A.x + D.x) / 2} y={dimY + 16} fill={INK.muted} fontSize={12} textAnchor="middle" className="mono">
        d = {fmt(d, 3)}
      </text>
      {[{ p: A, name: 'A', coord: '(0,0)' }, { p: D, name: 'D', coord: `(${fmt(d, 2)},0)` }].map((j) => (
        <g key={j.name}>
          <rect x={j.p.x - 7} y={j.p.y - 7} width={14} height={14} rx={2} fill="#0c1118" stroke={INK.text} strokeWidth={2} />
          <circle cx={j.p.x} cy={j.p.y} r={2.6} fill={INK.text} />
          {labels && (
            <text x={j.p.x} y={j.p.y - 14} fill={INK.text} fontSize={13} fontWeight={700} textAnchor="middle">
              {j.name}
              <tspan fill={INK.muted} fontSize={10} fontWeight={400}> {j.coord}</tspan>
            </text>
          )}
        </g>
      ))}
    </g>
  );
}

function ArrowDefs() {
  return (
    <defs>
      <marker id="lab-arrow-r" markerWidth="9" markerHeight="9" refX="8" refY="3" orient="auto" markerUnits="strokeWidth">
        <path d="M0,0 L8,3 L0,6 Z" fill={INK.muted} />
      </marker>
      <marker id="lab-arrow-l" markerWidth="9" markerHeight="9" refX="1" refY="3" orient="auto" markerUnits="strokeWidth">
        <path d="M8,0 L0,3 L8,6 Z" fill={INK.muted} />
      </marker>
    </defs>
  );
}

/* ------------------------------- 原描点视图 ------------------------------- */

export interface TraceCanvasProps {
  version: ObservationVersion;
  spec: CalibSpec;
  /** pointId -> 所选候选在该点的残差（用于着色）；缺省按原始描点色。 */
  residualByPoint?: Map<string, number>;
  selectedPointId: string | null;
  onSelectPoint: (id: string) => void;
  onDragCommit: (id: string, x: number, y: number) => void;
}

export function TraceCanvas({ version, spec, residualByPoint, selectedPointId, onSelectPoint, onDragCommit }: TraceCanvasProps) {
  const W = 640;
  const H = 470;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null);
  const dragState = useRef<{ id: string; startSvg: { x: number; y: number }; moved: boolean } | null>(null);

  const pts = version.points;
  // 视图范围只按已提交点计算，拖拽过程中投影不跳动。
  const baseBounds = boundsOf([{ x: 0, y: 0 }, { x: spec.d, y: 0 }, ...pts.map((p) => ({ x: p.x, y: p.y }))], 0.9);
  const view = makeView(baseBounds.minX, baseBounds.maxX, baseBounds.minY, baseBounds.maxY, W, H, 48);

  const orderPath = pts
    .map((p, i) => {
      const s = view.toSvg(p);
      return `${i === 0 ? 'M' : 'L'}${s.x.toFixed(1)},${s.y.toFixed(1)}`;
    })
    .join(' ');

  function handlePointerDown(e: RPointerEvent<SVGGElement>, p: ObservationVersion['points'][number]) {
    e.preventDefault();
    e.stopPropagation();
    const svg = svgRef.current;
    if (svg) {
      try { svg.setPointerCapture(e.pointerId); } catch { /* 某些环境不支持 */ }
    }
    dragState.current = { id: p.id, startSvg: pointerSvg(svg!, e), moved: false };
    setDrag({ id: p.id, x: p.x, y: p.y });
    onSelectPoint(p.id);
  }

  function handlePointerMove(e: RPointerEvent<SVGSVGElement>) {
    const ds = dragState.current;
    const svg = svgRef.current;
    if (!ds || !svg) return;
    const s = pointerSvg(svg, e);
    if (Math.hypot(s.x - ds.startSvg.x, s.y - ds.startSvg.y) > 4) ds.moved = true;
    const w = view.toWorld(s.x, s.y);
    setDrag({ id: ds.id, x: w.x, y: w.y });
  }

  function handlePointerUp(e: RPointerEvent<SVGSVGElement>) {
    const ds = dragState.current;
    dragState.current = null;
    if (ds && ds.moved && svgRef.current) {
      const s = pointerSvg(svgRef.current, e);
      const w = view.toWorld(s.x, s.y);
      onDragCommit(ds.id, w.x, w.y);
    }
    setDrag(null);
  }

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label="原描点与可拖拽动铰标记"
      style={{ width: '100%', height: 'auto', display: 'block', background: '#0b1017', borderRadius: 8, touchAction: 'none' }}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <ArrowDefs />
      <GroundLayer view={view} d={spec.d} />
      {/* 描点次序辅助线：仅表示连线顺序，不是机构运动轨迹 */}
      <path d={orderPath} fill="none" stroke="#3a4a5e" strokeWidth={1.2} strokeDasharray="3 5" opacity={0.8} />
      {pts.map((p, i) => {
        const live = drag?.id === p.id ? drag : p;
        const s = view.toSvg(live);
        const isDragging = drag?.id === p.id;
        const selected = selectedPointId === p.id;
        const eVal = residualByPoint?.get(p.id);
        const fill =
          eVal === undefined || !Number.isFinite(eVal)
            ? INK.trace
            : eVal > spec.E + 1e-12
              ? INK.bad
              : INK.ok;
        return (
          <g
            key={p.id}
            onPointerDown={(e) => handlePointerDown(e, p)}
            style={{ cursor: isDragging ? 'grabbing' : 'grab' }}
          >
            {p.role === 'outlier' && (
              <circle cx={s.x} cy={s.y} r={13} fill="none" stroke={INK.bad} strokeWidth={1.4} strokeDasharray="4 3" opacity={0.9} />
            )}
            {selected && <circle cx={s.x} cy={s.y} r={13} fill="none" stroke={INK.text} strokeWidth={1.6} />}
            <circle cx={s.x} cy={s.y} r={isDragging ? 9 : 7.5} fill={fill} stroke="#0b1017" strokeWidth={2} />
            <text x={s.x} y={s.y - 16} fill={INK.text} fontSize={12} fontWeight={700} textAnchor="middle">
              {i + 1}
              {p.role === 'outlier' ? <tspan fill={INK.bad} fontSize={10}> 偏</tspan> : null}
            </text>
            <text x={s.x} y={s.y + 26} fill={INK.muted} fontSize={10.5} textAnchor="middle" className="mono">
              θ={fmt(p.theta, 3)}
            </text>
            {isDragging && (
              <text x={s.x + 12} y={s.y - 10} fill={INK.warn} fontSize={11} className="mono">
                ({fmt(live.x, 2)}, {fmt(live.y, 2)})
              </text>
            )}
          </g>
        );
      })}
      <text x={W - 12} y={H - 12} fill={INK.muted} fontSize={11} textAnchor="end">
        拖拽标记 C 即产生新观测版本；虚线仅为描点次序
      </text>
    </svg>
  );
}

/* ------------------------------- 候选机构视图 ------------------------------- */

export interface CandidateCanvasProps {
  candidate: FitCandidate | null;
  evidence?: IntervalEvidence | null;
  inspectTheta: number;
  onPickPoint?: (pointId: string, theta: number) => void;
}

export function CandidateCanvas({ candidate, evidence, inspectTheta, onPickPoint }: CandidateCanvasProps) {
  const W = 640;
  const H = 470;
  if (!candidate) {
    return (
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', background: '#0b1017', borderRadius: 8 }}>
        <text x={W / 2} y={H / 2} fill={INK.muted} fontSize={15} textAnchor="middle">
          暂无拟合候选：点击“运行数值拟合”
        </text>
      </svg>
    );
  }
  const spec = candidate.specSnapshot;
  const { d, sign } = spec;
  const p = candidate.params;
  const obsVecs = candidate.perPoint.map((r) => r.observed);
  const traj = sampleTrajectory(d, p, sign, candidate.thetaRange.lo, candidate.thetaRange.hi, 260);
  const inspect = predictC(inspectTheta, p, d, sign);
  const circleExtents: Vec2[] = [];
  if (inspect.ok) {
    circleExtents.push(
      { x: inspect.B.x - p.l, y: inspect.B.y }, { x: inspect.B.x + p.l, y: inspect.B.y },
      { x: inspect.B.x, y: inspect.B.y - p.l }, { x: inspect.B.x, y: inspect.B.y + p.l },
      { x: d - p.q, y: 0 }, { x: d + p.q, y: 0 },
    );
  }
  const b = boundsOf([{ x: 0, y: 0 }, { x: d, y: 0 }, ...obsVecs, ...traj.map((t) => t.c), ...circleExtents], 0.8);
  const view = makeView(b.minX, b.maxX, b.minY, b.maxY, W, H, 48);

  const trajPath = traj
    .map((t, i) => {
      const s = view.toSvg(t.c);
      return `${i === 0 ? 'M' : 'L'}${s.x.toFixed(1)},${s.y.toFixed(1)}`;
    })
    .join(' ');

  const inspectedResidual =
    candidate.perPoint.find((r) => Math.abs(r.theta - inspectTheta) < 1e-9) ?? null;
  const statusColor =
    candidate.status === 'compliant' ? INK.ok : candidate.status === 'rejected-e' ? INK.bad : INK.warn;

  const Bsvg = inspect.ok ? view.toSvg(inspect.B) : null;
  const Dsvg = view.toSvg({ x: d, y: 0 });
  const Csvg = inspect.ok ? view.toSvg(inspect.c) : null;
  const roots = inspect.ok ? inspect.roots : circleIntersections({ x: 0, y: 0 }, { x: d, y: 0 }, p.l, p.q);
  const cPlusSvg = roots.cPlus ? view.toSvg(roots.cPlus) : null;
  const cMinusSvg = roots.cMinus ? view.toSvg(roots.cMinus) : null;
  const circleB = Bsvg ? { cx: Bsvg.x, cy: Bsvg.y, r: p.l * view.scale } : null;
  const circleD = { cx: Dsvg.x, cy: Dsvg.y, r: p.q * view.scale };

  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="候选四杆机构与真实轨迹" style={{ width: '100%', height: 'auto', display: 'block', background: '#0b1017', borderRadius: 8 }}>
      <ArrowDefs />
      <GroundLayer view={view} d={d} />

      {/* 真实解析 Coupler 轨迹（连续角区密采样） */}
      <path
        d={trajPath}
        fill="none"
        stroke={evidence && !evidence.pass ? INK.warn : INK.crank}
        strokeWidth={2.4}
        strokeLinecap="round"
        opacity={0.9}
        strokeDasharray={evidence && !evidence.pass ? '8 5' : undefined}
      />

      {/* 观测描点（按该候选残差着色，可点选时刻） */}
      {candidate.perPoint.map((r, i) => {
        const s = view.toSvg(r.observed);
        const isInspect = inspectedResidual?.pointId === r.pointId;
        const fill = !Number.isFinite(r.residual) ? INK.bad : r.residual > spec.E + 1e-12 ? INK.bad : INK.ok;
        return (
          <g key={r.pointId} onClick={() => onPickPoint?.(r.pointId, r.theta)} style={{ cursor: onPickPoint ? 'pointer' : 'default' }}>
            <circle cx={s.x} cy={s.y} r={isInspect ? 6.5 : 4.5} fill="none" stroke={fill} strokeWidth={isInspect ? 2.2 : 1.2} opacity={0.95} />
            <circle cx={s.x} cy={s.y} r={2} fill={fill} />
            <text x={s.x + 7} y={s.y - 6} fill={INK.muted} fontSize={10}>
              {i + 1}
            </text>
          </g>
        );
      })}

      {/* 指定时刻的两个圆 */}
      {circleB && <circle cx={circleB.cx} cy={circleB.cy} r={circleB.r} fill="rgba(240,163,94,0.05)" stroke={INK.coupler} strokeWidth={1.3} strokeDasharray="6 4" opacity={0.8} />}
      <circle cx={circleD.cx} cy={circleD.cy} r={circleD.r} fill="rgba(94,200,168,0.05)" stroke={INK.rocker} strokeWidth={1.3} strokeDasharray="6 4" opacity={0.8} />

      {/* 误差线段 C* ↔ 观测 */}
      {inspectedResidual?.Cstar && Number.isFinite(inspectedResidual.residual) && (
        (() => {
          const a = view.toSvg(inspectedResidual.Cstar);
          const b = view.toSvg(inspectedResidual.observed);
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2;
          return (
            <g>
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={INK.bad} strokeWidth={1.8} strokeDasharray="4 3" />
              <text x={mx} y={my - 6} fill={INK.bad} fontSize={11} className="mono" textAnchor="middle">
                e={fmt(inspectedResidual.residual, 3)}
              </text>
            </g>
          );
        })()
      )}

      {/* 机构杆 */}
      {Bsvg && Csvg && (
        <g strokeLinecap="round">
          <line x1={Dsvg.x} y1={Dsvg.y} x2={Bsvg.x} y2={Bsvg.y} stroke={INK.axis} strokeWidth={1} strokeDasharray="2 4" />
          <line x1={view.toSvg({ x: 0, y: 0 }).x} y1={view.toSvg({ x: 0, y: 0 }).y} x2={Bsvg.x} y2={Bsvg.y} stroke={INK.crank} strokeWidth={4.5} />
          <line x1={Bsvg.x} y1={Bsvg.y} x2={Csvg.x} y2={Csvg.y} stroke={INK.coupler} strokeWidth={4.5} />
          <line x1={Csvg.x} y1={Csvg.y} x2={Dsvg.x} y2={Dsvg.y} stroke={INK.rocker} strokeWidth={4.5} />
        </g>
      )}

      {/* 两个交根候选 */}
      {cPlusSvg && (
        <g>
          <rect x={cPlusSvg.x - 5} y={cPlusSvg.y - 5} width={10} height={10} transform={`rotate(45 ${cPlusSvg.x} ${cPlusSvg.y})`} fill={sign === 1 ? 'none' : INK.text} stroke={INK.text} strokeWidth={1.6} />
          <text x={cPlusSvg.x + 9} y={cPlusSvg.y - 8} fill={INK.muted} fontSize={11}>C₊（cross&gt;0）</text>
        </g>
      )}
      {cMinusSvg && (
        <g>
          <rect x={cMinusSvg.x - 5} y={cMinusSvg.y - 5} width={10} height={10} transform={`rotate(45 ${cMinusSvg.x} ${cMinusSvg.y})`} fill={sign === -1 ? 'none' : INK.text} stroke={INK.text} strokeWidth={1.6} />
          <text x={cMinusSvg.x + 9} y={cMinusSvg.y + 16} fill={INK.muted} fontSize={11}>C₋（cross&lt;0）</text>
        </g>
      )}

      {/* 铰点 B / C* */}
      {Bsvg && (
        <g>
          <circle cx={Bsvg.x} cy={Bsvg.y} r={6.5} fill={INK.crank} stroke="#0b1017" strokeWidth={2} />
          <text x={Bsvg.x - 10} y={Bsvg.y - 10} fill={INK.crank} fontSize={13} fontWeight={700} textAnchor="end">B</text>
        </g>
      )}
      {Csvg && (
        <g>
          <circle cx={Csvg.x} cy={Csvg.y} r={8} fill={statusColor} stroke="#0b1017" strokeWidth={2.2} />
          <text x={Csvg.x + 12} y={Csvg.y + 4} fill={statusColor} fontSize={13} fontWeight={700}>
            C* 支{sign > 0 ? '+' : '−'} θ={fmt(inspectTheta, 3)}
          </text>
        </g>
      )}
      {!inspect.ok && (
        <text x={W / 2} y={H / 2} fill={INK.bad} fontSize={15} textAnchor="middle">
          当前 θ 下两圆{roots.state === 'tangent' ? '相切' : roots.state === 'disjoint' ? '不相交' : '退化'}，无分支根
        </text>
      )}
      <text x={W - 12} y={H - 12} fill={INK.muted} fontSize={11} textAnchor="end">
        蓝线＝解析真实轨迹（{candidate.thetaRange.lo.toFixed(2)}~{candidate.thetaRange.hi.toFixed(2)}）
      </text>
    </svg>
  );
}

/* ------------------------------- 确认机构播放器 ------------------------------- */

export function PlayerCanvas({ mechanism, theta }: { mechanism: ConfirmedMechanism; theta: number }) {
  const W = 560;
  const H = 380;
  const { d, sign, params, range, evidence } = mechanism;
  const traj = sampleTrajectory(d, params, sign, range.lo, range.hi, 260);
  const inspect = predictC(theta, params, d, sign);
  const extents: Vec2[] = [
    { x: 0, y: 0 }, { x: d, y: 0 },
    ...traj.map((t) => t.c),
    { x: params.r, y: 0 }, { x: -params.r, y: 0 },
  ];
  if (inspect.ok) {
    extents.push(
      { x: inspect.B.x - params.l, y: inspect.B.y }, { x: inspect.B.x + params.l, y: inspect.B.y },
      { x: d - params.q, y: 0 }, { x: d + params.q, y: 0 },
    );
  }
  const b = boundsOf(extents, 0.7);
  const view = makeView(b.minX, b.maxX, b.minY, b.maxY, W, H, 40);
  const trajPath = traj.map((t, i) => {
    const s = view.toSvg(t.c);
    return `${i === 0 ? 'M' : 'L'}${s.x.toFixed(1)},${s.y.toFixed(1)}`;
  }).join(' ');
  const A = view.toSvg({ x: 0, y: 0 });
  const D = view.toSvg({ x: d, y: 0 });
  const B = inspect.ok ? view.toSvg(inspect.B) : null;
  const C = inspect.ok ? view.toSvg(inspect.c) : null;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="确认后的独立四杆机构播放器" style={{ width: '100%', height: 'auto', display: 'block', background: '#0b1017', borderRadius: 8 }}>
      <ArrowDefs />
      <GroundLayer view={view} d={d} />
      <path d={trajPath} fill="none" stroke={INK.crank} strokeWidth={2.2} opacity={0.85} />
      {B && C && (
        <g strokeLinecap="round">
          <line x1={A.x} y1={A.y} x2={B.x} y2={B.y} stroke={INK.crank} strokeWidth={4.5} />
          <line x1={B.x} y1={B.y} x2={C.x} y2={C.y} stroke={INK.coupler} strokeWidth={4.5} />
          <line x1={C.x} y1={C.y} x2={D.x} y2={D.y} stroke={INK.rocker} strokeWidth={4.5} />
        </g>
      )}
      {B && <circle cx={B.x} cy={B.y} r={6} fill={INK.crank} stroke="#0b1017" strokeWidth={2} />}
      {C && <circle cx={C.x} cy={C.y} r={7.5} fill={INK.ok} stroke="#0b1017" strokeWidth={2} />}
      <text x={12} y={22} fill={INK.text} fontSize={12} className="mono">
        独立机构 r={fmt(params.r, 3)} l={fmt(params.l, 3)} q={fmt(params.q, 3)} 支{sign > 0 ? '+' : '−'}
      </text>
      <text x={12} y={40} fill={evidence.pass ? INK.ok : INK.warn} fontSize={11}>
        已核角区 [{range.lo.toFixed(3)}, {range.hi.toFixed(3)}] 解析资格{evidence.pass ? '通过' : '未通过'}
      </text>
      <text x={W - 12} y={H - 12} fill={INK.muted} fontSize={11} textAnchor="end" className="mono">
        θ = {fmt(theta, 4)} rad
      </text>
    </svg>
  );
}
