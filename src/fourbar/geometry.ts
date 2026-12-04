/**
 * 四杆几何核：两圆交根、固定装配符号分支、逐点残差与连续角区解析资格。
 *
 * 本文件全部为纯函数（除显式传入的确定性采样外），可被拟合器、UI、
 * 导出导入独立核验与单元测试共用。
 */
import type {
  AssemblySign,
  CalibSpec,
  CircleState,
  FitCandidate,
  IntervalEvidence,
  ObsPoint,
  Params3,
  PointResidual,
  Vec2,
} from './types';

export const TAU = Math.PI * 2;

/** 长度量判定容差（世界坐标尺度约 0~8，双精度误差远小于此）。 */
export const GEOM_EPS = 1e-9;
/** 连续资格的解析裕度闸门：小于该裕度视为相切/近死点，不进入确认。 */
export const QUAL_MARGIN_EPS = 1e-8;
/** 稠密佐证采样数。 */
export const DENSE_SAMPLES = 401;

export function vec(x: number, y: number): Vec2 {
  return { x, y };
}
export function add(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}
export function sub(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}
export function scale(a: Vec2, k: number): Vec2 {
  return { x: a.x * k, y: a.y * k };
}
export function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
/** 二维叉积 cross(u,v) = ux·vy - uy·vx（数学坐标 y 向上）。 */
export function cross(u: Vec2, v: Vec2): number {
  return u.x * v.y - u.y * v.x;
}

/** 曲柄铰位置 B = r(cosθ, sinθ)。 */
export function crankB(theta: number, r: number): Vec2 {
  return { x: r * Math.cos(theta), y: r * Math.sin(theta) };
}

export const FIXED_A: Vec2 = { x: 0, y: 0 };
export function fixedD(d: number): Vec2 {
  return { x: d, y: 0 };
}

export interface CircleRoots {
  state: CircleState;
  /** |D-B|，退化时为 0。 */
  a: number;
  B: Vec2;
  D: Vec2;
  /** 公共弦中点（B 到 D 方向上的垂足）。 */
  foot: Vec2;
  /** B→D 单位方向逆时针旋转 90° 的单位法向。 */
  normal: Vec2;
  /** 交点到公共弦的半高 h（相切时为 0）。 */
  height: number;
  /** h²（未钳制，供诊断）。 */
  h2: number;
  /** cross(D-B, C-B) > 0 的根（本文件约定的 + 支）。 */
  cPlus: Vec2 | null;
  /** cross(D-B, C-B) < 0 的根（- 支）。 */
  cMinus: Vec2 | null;
}

/**
 * 求以 B 为心半径 l、以 D 为心半径 q 的两圆交点。
 * 符号约定：令 e=(D-B)/a、n=(-e_y,e_x)（e 逆时针转 90°），
 * 则 C+ = F + h·n 满足 cross(D-B, C+ - B) = a·h > 0；
 * C- = F - h·n 满足叉积 < 0。因此用户声明的 sign 直接选定唯一根，
 * 全区间不得换根。
 */
export function circleIntersections(B: Vec2, D: Vec2, l: number, q: number): CircleRoots {
  const w = sub(D, B);
  const a2 = w.x * w.x + w.y * w.y;
  const a = Math.sqrt(a2);
  const scaleRef = Math.max(1, l, q, a);
  const lenTol = GEOM_EPS * scaleRef;

  if (a <= lenTol) {
    // 两圆心重合：l≈q 时圆重合（无穷多交点），否则同心不相交。
    if (Math.abs(l - q) <= lenTol) {
      return {
        state: 'coincident-circles', a: 0, B, D, foot: { ...B },
        normal: { x: 0, y: 1 }, height: 0, h2: 0, cPlus: null, cMinus: null,
      };
    }
    return {
      state: 'centers-coincident', a: 0, B, D, foot: { ...B },
      normal: { x: 0, y: 1 }, height: 0, h2: -1, cPlus: null, cMinus: null,
    };
  }

  const e = { x: w.x / a, y: w.y / a };
  const n = { x: -e.y, y: e.x };
  // 垂足 F = B + x·e，x = (l² - q² + a²)/(2a)
  const xAlong = (l * l - q * q + a2) / (2 * a);
  const foot = add(B, scale(e, xAlong));
  const h2 = l * l - xAlong * xAlong;
  const hTol2 = GEOM_EPS * scaleRef * (GEOM_EPS * scaleRef + 2 * Math.abs(xAlong)) + GEOM_EPS * GEOM_EPS * scaleRef * scaleRef;

  if (h2 < -hTol2) {
    return { state: 'disjoint', a, B, D, foot, normal: n, height: 0, h2, cPlus: null, cMinus: null };
  }
  const h = Math.sqrt(Math.max(0, h2));
  if (h <= lenTol) {
    // 相切（含外切 a=l+q 与内切 a=|l-q|）：两根重合，按题目不进入确认运动。
    const c = add(foot, scale(n, 0));
    return { state: 'tangent', a, B, D, foot, normal: n, height: 0, h2, cPlus: c, cMinus: c };
  }
  const cPlus = add(foot, scale(n, h));
  const cMinus = add(foot, scale(n, -h));
  return { state: 'two', a, B, D, foot, normal: n, height: h, h2, cPlus, cMinus };
}

/** 按声明装配符号选取分支根；几何不可解时返回 null。 */
export function branchRoot(roots: CircleRoots, sign: AssemblySign): Vec2 | null {
  if (roots.state !== 'two') return null;
  return sign === 1 ? roots.cPlus : roots.cMinus;
}

/** 给定参数与 θ，计算候选机构在声明分支上的 C*。 */
export function predictC(
  theta: number,
  p: Params3,
  d: number,
  sign: AssemblySign,
): { ok: true; c: Vec2; roots: CircleRoots; B: Vec2 } | { ok: false; roots: CircleRoots; B: Vec2 } {
  const B = crankB(theta, p.r);
  const roots = circleIntersections(B, fixedD(d), p.l, p.q);
  const c = branchRoot(roots, sign);
  return c ? { ok: true, c, roots, B } : { ok: false, roots, B };
}

/** Huber 标量损失：e≤δ 取 e²/2，否则 δ(e-δ/2)。 */
export function huberLossScalar(e: number, delta: number): number {
  if (!Number.isFinite(e) || e < 0) return Number.POSITIVE_INFINITY;
  if (e <= delta) return 0.5 * e * e;
  return delta * (e - 0.5 * delta);
}

export interface EvaluateAllResult {
  residuals: PointResidual[];
  maxResidual: number;
  meanResidual: number;
  sse: number;
  huber: number;
  geometryFailures: number;
}

/** 逐点核验：残差、两个圆候选、叉积符号与杆长残差。 */
export function evaluateObservation(
  point: ObsPoint,
  p: Params3,
  d: number,
  sign: AssemblySign,
): PointResidual {
  const obs: Vec2 = { x: point.x, y: point.y };
  const B = crankB(point.theta, p.r);
  const D = fixedD(d);
  const roots = circleIntersections(B, D, p.l, p.q);
  const cStar = branchRoot(roots, sign);
  const cOther = roots.state === 'two' ? (sign === 1 ? roots.cMinus : roots.cPlus) : roots.cPlus;
  const residual = cStar ? dist(cStar, obs) : Number.POSITIVE_INFINITY;
  const crossValue = cStar ? cross(sub(D, B), sub(cStar, B)) : Number.NaN;
  const observedCrossValue = cross(sub(D, B), sub(obs, B));
  return {
    pointId: point.id,
    theta: point.theta,
    role: point.role,
    observed: obs,
    B,
    Cstar: cStar,
    Cother: cOther,
    rootState: roots.state,
    residual,
    crossValue,
    observedCrossValue,
    linkLResidual: dist(obs, B) - p.l,
    linkQResidual: dist(obs, D) - p.q,
  };
}

export function evaluateAll(
  points: ObsPoint[],
  spec: Pick<CalibSpec, 'd' | 'sign' | 'huberDelta'>,
  p: Params3,
): EvaluateAllResult {
  const residuals = points.map((pt) => evaluateObservation(pt, p, spec.d, spec.sign));
  let maxResidual = 0;
  let sumResidual = 0;
  let sse = 0;
  let huber = 0;
  let geometryFailures = 0;
  for (const r of residuals) {
    if (!Number.isFinite(r.residual)) {
      geometryFailures += 1;
      maxResidual = Number.POSITIVE_INFINITY;
      continue;
    }
    maxResidual = Math.max(maxResidual, r.residual);
    sumResidual += r.residual;
    sse += r.residual * r.residual;
    huber += huberLossScalar(r.residual, spec.huberDelta);
  }
  return {
    residuals,
    maxResidual,
    meanResidual: residuals.length ? sumResidual / residuals.length : 0,
    sse,
    huber,
    geometryFailures,
  };
}

/** 主体点 / 偏点分组：显式 role 优先，否则末点视为偏点（对应题目 9 点场景）。 */
export function groupErrors(residuals: PointResidual[]): {
  main: PointResidual[];
  outlier: PointResidual[];
} {
  const hasRole = residuals.some((r) => r.role === 'outlier' || r.role === 'main');
  if (hasRole) {
    return {
      main: residuals.filter((r) => r.role !== 'outlier'),
      outlier: residuals.filter((r) => r.role === 'outlier'),
    };
  }
  if (residuals.length <= 1) return { main: residuals, outlier: [] };
  return { main: residuals.slice(0, -1), outlier: residuals.slice(-1) };
}

export function maxOf(rs: PointResidual[]): number {
  return rs.reduce((m, r) => (Number.isFinite(r.residual) ? Math.max(m, r.residual) : Number.POSITIVE_INFINITY), 0);
}
export function meanOf(rs: PointResidual[]): number {
  if (rs.length === 0) return 0;
  return rs.reduce((s, r) => s + (Number.isFinite(r.residual) ? r.residual : 0), 0) / rs.length;
}

/** 给定 a=|D-B| 时两圆交点半高 h（可行域内）。 */
export function heightForA(a: number, l: number, q: number): number {
  if (a <= 0) return 0;
  const outer = l + q;
  const inner = Math.abs(l - q);
  const h2 = ((outer * outer - a * a) * (a * a - inner * inner)) / (4 * a * a);
  return Math.sqrt(Math.max(0, h2));
}

/**
 * 解析连续角区资格核验。
 *
 * a²(θ)=d²+r²-2dr cosθ，d,r>0，故其极值只在端点或 sinθ=0（θ=kπ）处；
 * 在这些候选角上取 aMin/aMax。三角形不等式要求 |l-q| < a(θ) < l+q 对所有 θ 成立，
 * 等价于 aMin > |l-q| 且 aMax < l+q（严格）。h²(a) 关于 u=a² 是凹函数，
 * 其在 u 值域上的最小值出现在端点，故 minHeight 只需算 aMin/aMax 两处。
 * 相切角通过 cosθ=(d²+r²-A²)/(2dr) 解析求解并收集区间内的 2kπ±α 解。
 */
export function analyzeInterval(
  d: number,
  p: Params3,
  sign: AssemblySign,
  thetaLo: number,
  thetaHi: number,
): IntervalEvidence {
  const reasons: string[] = [];
  const { r, l, q } = p;

  if (![d, r, l, q].every((v) => Number.isFinite(v) && v > 0)) {
    return {
      thetaLo, thetaHi, aMin: NaN, aMax: NaN, aMinTheta: [], aMaxTheta: [],
      outerMargin: NaN, innerMargin: NaN, minHeight: NaN, tangentThetas: [],
      centerCoincident: false, analyticPass: false, denseSamples: 0,
      denseMinAbsCross: 0, denseSignOk: false, pass: false,
      reasons: ['参数必须全部为正有限数'],
    };
  }
  if (!(thetaHi > thetaLo) || !Number.isFinite(thetaLo) || !Number.isFinite(thetaHi)) {
    return {
      thetaLo, thetaHi, aMin: NaN, aMax: NaN, aMinTheta: [], aMaxTheta: [],
      outerMargin: NaN, innerMargin: NaN, minHeight: NaN, tangentThetas: [],
      centerCoincident: false, analyticPass: false, denseSamples: 0,
      denseMinAbsCross: 0, denseSignOk: false, pass: false,
      reasons: ['角区首尾必须满足 θHi > θLo'],
    };
  }

  // 收集 a² 的解析极值候选角：端点 + 区间内所有 kπ。
  const candidates: number[] = [thetaLo, thetaHi];
  const kStart = Math.ceil(thetaLo / Math.PI);
  const kEnd = Math.floor(thetaHi / Math.PI);
  for (let k = kStart; k <= kEnd; k += 1) {
    const t = k * Math.PI;
    if (t > thetaLo + GEOM_EPS && t < thetaHi - GEOM_EPS) candidates.push(t);
  }
  const a2At = (t: number) => d * d + r * r - 2 * d * r * Math.cos(t);
  let aMin = Infinity;
  let aMax = -Infinity;
  const aMinTheta: number[] = [];
  const aMaxTheta: number[] = [];
  for (const t of candidates) {
    const a2 = a2At(t);
    const a = Math.sqrt(Math.max(0, a2));
    if (a < aMin - GEOM_EPS) { aMin = a; aMinTheta.length = 0; aMinTheta.push(t); }
    else if (Math.abs(a - aMin) <= GEOM_EPS) aMinTheta.push(t);
    if (a > aMax + GEOM_EPS) { aMax = a; aMaxTheta.length = 0; aMaxTheta.push(t); }
    else if (Math.abs(a - aMax) <= GEOM_EPS) aMaxTheta.push(t);
  }

  const outerMargin = l + q - aMax;
  const innerMargin = aMin - Math.abs(l - q);
  const hAtMin = heightForA(aMin, l, q);
  const hAtMax = heightForA(aMax, l, q);
  const minHeight = Math.min(hAtMin, hAtMax);
  const centerCoincident = aMin <= GEOM_EPS * Math.max(1, d, r);

  // 解析相切角：a(θ)=l+q（外切）或 a=|l-q|（内切）。
  const tangentThetas: number[] = [];
  for (const target of [l + q, Math.abs(l - q)]) {
    if (target <= 0) continue;
    const cosRatio = (d * d + r * r - target * target) / (2 * d * r);
    if (cosRatio < -1 - GEOM_EPS || cosRatio > 1 + GEOM_EPS) continue;
    const alpha = Math.acos(Math.min(1, Math.max(-1, cosRatio)));
    for (let k = Math.floor(thetaLo / TAU) - 1; k <= Math.ceil(thetaHi / TAU) + 1; k += 1) {
      for (const t of [2 * k * Math.PI + alpha, 2 * k * Math.PI - alpha]) {
        if (t >= thetaLo - GEOM_EPS && t <= thetaHi + GEOM_EPS) {
          if (!tangentThetas.some((x) => Math.abs(x - t) < 1e-10)) tangentThetas.push(t);
        }
      }
    }
  }
  tangentThetas.sort((a, b) => a - b);

  let analyticPass = true;
  if (centerCoincident) {
    analyticPass = false;
    reasons.push('区间内出现 B 与 D 重合（a=0），两圆退化，不能确认运动');
  }
  if (outerMargin <= QUAL_MARGIN_EPS) {
    analyticPass = false;
    reasons.push(`外切裕度 (l+q)-aMax=${outerMargin.toExponential(3)} ≤ ${QUAL_MARGIN_EPS.toExponential(1)}：区间内存在外切/相切或过于接近，禁止确认`);
  }
  if (innerMargin <= QUAL_MARGIN_EPS) {
    analyticPass = false;
    reasons.push(`内切裕度 aMin-|l-q|=${innerMargin.toExponential(3)} ≤ ${QUAL_MARGIN_EPS.toExponential(1)}：区间内存在内切/相切或过于接近，禁止确认`);
  }
  if (minHeight <= QUAL_MARGIN_EPS) {
    analyticPass = false;
    reasons.push(`最小交点半高 h_min=${minHeight.toExponential(3)} 过小：两圆在区间内相切或近相切（死点风险）`);
  }
  if (tangentThetas.length > 0) {
    analyticPass = false;
    reasons.push(`解析求出区间内相切角：${tangentThetas.map((t) => t.toFixed(6)).join('、')}（两圆相切不进入确认运动）`);
  }
  if (analyticPass) {
    reasons.push(
      `解析边界通过：a∈[${aMin.toFixed(4)}, ${aMax.toFixed(4)}]，外裕度 ${outerMargin.toFixed(4)}、内裕度 ${innerMargin.toFixed(4)}、h_min=${minHeight.toFixed(4)}，全程严格相交且无相切角`,
    );
  }

  // 稠密数值佐证：固定符号下叉积必须全程同号且非零（不参与闸门判定）。
  let denseMinAbsCross = Infinity;
  let denseSignOk = true;
  for (let i = 0; i < DENSE_SAMPLES; i += 1) {
    const t = thetaLo + ((thetaHi - thetaLo) * i) / (DENSE_SAMPLES - 1);
    const pred = predictC(t, p, d, sign);
    if (!pred.ok) {
      denseSignOk = false;
      denseMinAbsCross = 0;
      break;
    }
    const cv = cross(sub(pred.roots.D, pred.B), sub(pred.c, pred.B));
    denseMinAbsCross = Math.min(denseMinAbsCross, Math.abs(cv));
    if (Math.sign(cv) !== sign || Math.abs(cv) <= GEOM_EPS) denseSignOk = false;
  }
  if (!denseSignOk) reasons.push(`稠密佐证（${DENSE_SAMPLES} 点）发现符号翻转或退化；解析闸门结论仍以上面的边界证据为准`);
  else reasons.push(`稠密佐证 ${DENSE_SAMPLES} 点：cross 全程与声明符号 ${sign > 0 ? '+' : '-'} 同号，min|cross|=${denseMinAbsCross.toFixed(4)}`);

  return {
    thetaLo, thetaHi, aMin, aMax, aMinTheta, aMaxTheta,
    outerMargin, innerMargin, minHeight, tangentThetas, centerCoincident,
    analyticPass, denseSamples: DENSE_SAMPLES, denseMinAbsCross: Number.isFinite(denseMinAbsCross) ? denseMinAbsCross : 0,
    denseSignOk, pass: analyticPass && denseSignOk, reasons,
  };
}

/** 沿声明分支密采样真实 C(θ) 轨迹（解析运动，绝不用观测点直线代替）。 */
export function sampleTrajectory(
  d: number,
  p: Params3,
  sign: AssemblySign,
  thetaLo: number,
  thetaHi: number,
  n = 240,
): Array<{ theta: number; c: Vec2; B: Vec2 }> {
  const out: Array<{ theta: number; c: Vec2; B: Vec2 }> = [];
  for (let i = 0; i < n; i += 1) {
    const theta = thetaLo + ((thetaHi - thetaLo) * i) / (n - 1);
    const pred = predictC(theta, p, d, sign);
    if (pred.ok) out.push({ theta, c: pred.c, B: pred.B });
  }
  return out;
}

/**
 * 偏点不可达下界（用于强拖点案例的诊断）：
 * 任意候选 q∈[qLo,qHi] 时，模型 C* 必在以 D 为心、半径 q 的圆上，
 * 故观测 P 到任一 C* 的误差至少为 P 到 q 半径环带的距离。
 */
export function qReachLowerBound(P: Vec2, qBounds: [number, number], d: number): number {
  const rho = dist(P, fixedD(d));
  const [qLo, qHi] = qBounds;
  if (rho < qLo) return qLo - rho;
  if (rho > qHi) return rho - qHi;
  return 0;
}

/** 规格指纹：候选与资格记录归属判定用（稳定字符串，不依赖随机 id）。 */
export function specFingerprint(spec: CalibSpec): string {
  const b = spec.bounds;
  const lk = spec.locks;
  return [
    `d=${roundKey(spec.d)}`,
    `s=${spec.sign}`,
    `r=[${roundKey(b.r[0])},${roundKey(b.r[1])}]`,
    `l=[${roundKey(b.l[0])},${roundKey(b.l[1])}]`,
    `q=[${roundKey(b.q[0])},${roundKey(b.q[1])}]`,
    `E=${roundKey(spec.E)}`,
    `δ=${roundKey(spec.huberDelta)}`,
    `k=${spec.criterion}`,
    `lk=${lk.r ?? 'x'},${lk.l ?? 'x'},${lk.q ?? 'x'}`,
  ].join('|');
}

function roundKey(v: number): string {
  // 输入都是有限小数；保留 10 位足够区分，避免 0.1+0.2 类噪声。
  return Number(v.toFixed(10)).toString();
}

/** 把候选状态按硬 E 与资格证据归类（拟合器与导入核验共用）。 */
export function classifyCandidate(
  maxResidual: number,
  geometryFailures: number,
  evidence: IntervalEvidence | null,
  E: number,
): FitCandidate['status'] {
  if (geometryFailures > 0 || !Number.isFinite(maxResidual)) return 'failed';
  if (maxResidual > E + 1e-12) return 'rejected-e';
  if (evidence && !evidence.pass) return 'rejected-qualification';
  return 'compliant';
}
