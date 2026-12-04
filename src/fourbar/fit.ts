/**
 * 数值拟合器（自研，无第三方拟合库）。
 *
 * 路线（全部可在界面“求解过程”中核对）：
 *   1. 把每个自由杆长归一化到 [0,1]（锁定杆长固定），在归一化空间做
 *      确定性网格扫描（13^n，n=自由维数），给出全局覆盖的初筛；
 *   2. 数据启发初值：q 取各点 |C-D| 中位数；r 在界内 11 档网格上
 *      最小化 |C_obs-B(r)| 的中位绝对离散，l 取其中位数；
 *   3. 另有固定种子 LCG 的多初值与网格最优去重起点；
 *   4. 每个起点跑带界（投影钳制）Nelder-Mead 单纯形局部搜索，
 *      记录初值、迭代/评估数、每轮最优目标轨迹与收敛/停止原因；
 *   5. 全局最优再做一次紧单纯形抛光；
 *   6. 最终用权威逐点核验生成残差表，并跑解析连续角区资格；
 *      状态由“硬 E + 界 + 连续资格”统一归类，准则只影响优化目标，
 *      两路都保留全部观测、都用同一个硬 E 闸门。
 *
 * 未做全局最优证明：界面与文档只称“当前合规候选/当前最优候选”。
 */
import {
  analyzeInterval,
  branchRoot,
  circleIntersections,
  classifyCandidate,
  crankB,
  evaluateAll,
  groupErrors,
  huberLossScalar,
  maxOf,
  meanOf,
  specFingerprint,
} from './geometry';
import { labUid } from './presets';
import type {
  CalibSpec,
  CriterionKind,
  FitAttempt,
  FitCandidate,
  ObsPoint,
  Params3,
  QualificationRecord,
} from './types';

type DimKey = 'r' | 'l' | 'q';
interface Dim {
  key: DimKey;
  lo: number;
  hi: number;
}

export interface FitRunContext {
  cancelled?: () => boolean;
  onProgress?: (phase: string, progress: number, message: string) => void;
}

export interface FitBundle {
  sse: FitCandidate;
  huber: FitCandidate;
  qualifications: QualificationRecord[];
  cancelled: boolean;
  elapsedMs: number;
}

const GRID_N = 13;
const NM_MAX_ITER = 260;
const NM_TOL = 1e-7;

function mid(v: [number, number]): number {
  return (v[0] + v[1]) / 2;
}

function freeDims(spec: CalibSpec): Dim[] {
  return (['r', 'l', 'q'] as DimKey[])
    .filter((k) => spec.locks[k] === null)
    .map((k) => ({ key: k, lo: spec.bounds[k][0], hi: spec.bounds[k][1] }));
}

/** 锁定值 + 界中值构成的完整参数基底（自由维稍后覆盖）。 */
function baseParams(spec: CalibSpec): Params3 {
  return {
    r: spec.locks.r ?? mid(spec.bounds.r),
    l: spec.locks.l ?? mid(spec.bounds.l),
    q: spec.locks.q ?? mid(spec.bounds.q),
  };
}

function toNorm(p: Params3, dims: Dim[]): number[] {
  return dims.map((d) => (p[d.key] - d.lo) / (d.hi - d.lo));
}

function fromNorm(t: number[], dims: Dim[], base: Params3): Params3 {
  const p: Params3 = { ...base };
  dims.forEach((d, i) => {
    const tt = Math.min(1, Math.max(0, t[i] ?? 0));
    p[d.key] = d.lo + tt * (d.hi - d.lo);
  });
  return p;
}

function clampParamsToBounds(p: Params3, spec: CalibSpec): Params3 {
  const clampOne = (v: number, b: [number, number], locked: number | null) =>
    locked !== null ? locked : Math.min(b[1], Math.max(b[0], v));
  return {
    r: clampOne(p.r, spec.bounds.r, spec.locks.r),
    l: clampOne(p.l, spec.bounds.l, spec.locks.l),
    q: clampOne(p.q, spec.bounds.q, spec.locks.q),
  };
}

function median(values: number[]): number {
  const a = [...values].sort((x, y) => x - y);
  const n = a.length;
  if (n === 0) return 0;
  const midIdx = Math.floor(n / 2);
  return n % 2 ? (a[midIdx] ?? 0) : ((a[midIdx - 1] ?? 0) + (a[midIdx] ?? 0)) / 2;
}

/** 确定性 LCG（与造数同源常数风格），用于多初值。 */
function makeLcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return s / 4294967296;
  };
}

interface PointCache {
  theta: number;
  cx: number;
  sy: number;
  ox: number;
  oy: number;
}

function buildCache(points: ObsPoint[]): PointCache[] {
  return points.map((pt) => ({
    theta: pt.theta,
    cx: Math.cos(pt.theta),
    sy: Math.sin(pt.theta),
    ox: pt.x,
    oy: pt.y,
  }));
}

/** 轻量标量目标：只算准则损失 + 几何不可解重罚（搜索期不构造残差表）。 */
function makeScalarObjective(
  spec: CalibSpec,
  cache: PointCache[],
  criterion: CriterionKind,
  dims: Dim[],
  base: Params3,
) {
  let count = 0;
  const D = { x: spec.d, y: 0 };
  const f = (t: number[]): number => {
    count += 1;
    const p = fromNorm(t, dims, base);
    let loss = 0;
    let failures = 0;
    for (const c of cache) {
      const B = { x: p.r * c.cx, y: p.r * c.sy };
      const roots = circleIntersections(B, D, p.l, p.q);
      const C = branchRoot(roots, spec.sign);
      if (!C) {
        failures += 1;
        loss += 1e5;
        continue;
      }
      const e = Math.hypot(C.x - c.ox, C.y - c.oy);
      loss += criterion === 'sse' ? e * e : huberLossScalar(e, spec.huberDelta);
    }
    return loss + failures * 1e6;
  };
  return { f, get count() { return count; } };
}

interface NmResult {
  t: number[];
  f: number;
  iterations: number;
  evaluations: number;
  stopReason: string;
  trace: Array<[number, number]>;
  cancelled: boolean;
}

/** 带界 Nelder-Mead：所有单纯形顶点与试探点都投影回 [0,1] 归一化盒。 */
function nelderMead(
  t0: number[],
  f: (t: number[]) => number,
  ctx: FitRunContext,
  opts: { step?: number; maxIter?: number; tol?: number } = {},
): NmResult {
  const n = t0.length;
  const step = opts.step ?? 0.1;
  const maxIter = opts.maxIter ?? NM_MAX_ITER;
  const tol = opts.tol ?? NM_TOL;
  const clampT = (t: number[]) => t.map((v) => Math.min(1, Math.max(0, v)));

  // NM 自己计数评估次数（f 内部另有网格目标计数，互不影响）。
  let localEvals = 0;
  const wrapped = (t: number[]) => {
    localEvals += 1;
    return f(t);
  };

  interface Vert { t: number[]; f: number }
  const simplex: Vert[] = [{ t: clampT(t0.slice()), f: NaN }];
  for (let i = 0; i < n; i += 1) {
    // 起点贴界时把探测步指向盒内，避免退化重复顶点。
    const probe = (t0[i] ?? 0) + step;
    const ti = probe > 1 ? (t0[i] ?? 0) - step : probe < 0 ? (t0[i] ?? 0) + step : probe;
    const t = t0.slice();
    t[i] = ti;
    simplex.push({ t: clampT(t), f: NaN });
  }
  for (const s of simplex) s.f = wrapped(s.t);

  const trace: Array<[number, number]> = [[0, Math.min(...simplex.map((s) => s.f))]];
  let iter = 0;
  let stopReason = '';
  let cancelled = false;

  const distT = (a: number[], b: number[]) =>
    Math.sqrt(a.reduce((s, v, i) => s + ((v ?? 0) - (b[i] ?? 0)) ** 2, 0));

  while (iter < maxIter) {
    if (ctx.cancelled?.()) {
      cancelled = true;
      stopReason = '收到取消令牌：在单纯形迭代中停止，返回当前最优点（结果随旧任务丢弃）';
      break;
    }
    simplex.sort((a, b) => a.f - b.f);
    const best = simplex[0]!;
    const worst = simplex[n]!;
    const secondWorst = simplex[n - 1]!;
    const diameter = Math.max(...simplex.slice(1).map((s) => distT(s.t, best.t)));
    if (diameter < tol) {
      stopReason = `单纯形归一化直径 ${diameter.toExponential(2)} < ${tol.toExponential(0)}，局部收敛`;
      break;
    }
    if (iter > 15 && Math.abs(worst.f - best.f) < 1e-13 * Math.max(1, Math.abs(best.f))) {
      stopReason = `单纯形目标极差 ${Math.abs(worst.f - best.f).toExponential(2)} 过小，局部收敛`;
      break;
    }

    const centroid = best.t.map((_, i) =>
      simplex.slice(0, n).reduce((s, s2) => s + (s2.t[i] ?? 0), 0) / n,
    );
    // 反射
    const tR = clampT(centroid.map((c, i) => c + (c - (worst.t[i] ?? 0))));
    const fR = wrapped(tR);
    if (fR < best.f) {
      // 扩张
      const tE = clampT(centroid.map((c, i) => c + 2 * ((tR[i] ?? 0) - c)));
      const fE = wrapped(tE);
      if (fE < fR) simplex[n] = { t: tE, f: fE };
      else simplex[n] = { t: tR, f: fR };
    } else if (fR < secondWorst.f) {
      simplex[n] = { t: tR, f: fR };
    } else {
      // 收缩
      const tC = clampT(centroid.map((c, i) => c + 0.5 * ((worst.t[i] ?? 0) - c)));
      const fC = wrapped(tC);
      if (fC < worst.f) {
        simplex[n] = { t: tC, f: fC };
      } else {
        // 向最优点压缩
        for (let i = 1; i <= n; i += 1) {
          const tS = clampT(simplex[i]!.t.map((v, j) => (best.t[j] ?? 0) + 0.5 * ((v ?? 0) - (best.t[j] ?? 0))));
          simplex[i] = { t: tS, f: wrapped(tS) };
        }
      }
    }
    iter += 1;
    if (iter % 4 === 0) trace.push([iter, simplex[0]!.f]);
  }
  if (!stopReason) stopReason = `达到最大迭代 ${maxIter} 次仍未触发收敛阈值，返回当前最优（不声称全局最优）`;
  simplex.sort((a, b) => a.f - b.f);
  trace.push([iter, simplex[0]!.f]);
  return {
    t: simplex[0]!.t,
    f: simplex[0]!.f,
    iterations: iter,
    evaluations: localEvals,
    stopReason,
    trace: trace.slice(-80),
    cancelled,
  };
}

/** 数据启发初值：q 用距离中位数；r 网格最小化杆长离散；l 取对应中位数。 */
function dataDrivenStart(spec: CalibSpec, points: ObsPoint[]): Params3 {
  const D = { x: spec.d, y: 0 };
  const qVals = points.map((pt) => Math.hypot(pt.x - D.x, pt.y - D.y));
  const qInit = median(qVals);
  let bestR = mid(spec.bounds.r);
  let bestL = mid(spec.bounds.l);
  let bestSpread = Infinity;
  const N = 11;
  for (let i = 0; i < N; i += 1) {
    const r = spec.bounds.r[0] + ((spec.bounds.r[1] - spec.bounds.r[0]) * i) / (N - 1);
    const lVals = points.map((pt) => {
      const B = crankB(pt.theta, r);
      return Math.hypot(pt.x - B.x, pt.y - B.y);
    });
    const lMed = median(lVals);
    const spread = median(lVals.map((v) => Math.abs(v - lMed)));
    if (spread < bestSpread - 1e-12) {
      bestSpread = spread;
      bestR = r;
      bestL = lMed;
    }
  }
  return clampParamsToBounds({ r: bestR, l: bestL, q: qInit }, spec);
}

interface StartSeed {
  label: string;
  kind: FitAttempt['kind'];
  p: Params3;
}

/** 单个准则的完整多初值拟合，返回候选（含全部尝试记录与资格记录）。 */
function fitOne(
  criterion: CriterionKind,
  spec: CalibSpec,
  points: ObsPoint[],
  ctx: FitRunContext,
  nowIso: string,
): { candidate: FitCandidate; qualification: QualificationRecord } {
  const startedAt = performanceNow();
  const dims = freeDims(spec);
  const base = baseParams(spec);
  const cache = buildCache(points);
  const objective = makeScalarObjective(spec, cache, criterion, dims, base);
  const n = dims.length;
  const thetaLo = Math.min(...points.map((p) => p.theta));
  const thetaHi = Math.max(...points.map((p) => p.theta));
  const attempts: FitAttempt[] = [];

  const progress = (phase: string, frac: number, message: string) =>
    ctx.onProgress?.(`${criterion === 'sse' ? '平方和' : 'Huber'}·${phase}`, frac, message);

  // ---- 阶段 1：确定性网格扫描 ----
  const gridTs: number[][] = [];
  const combo = new Array<number>(n).fill(0);
  const totalGrid = GRID_N ** n;
  const walkGrid = (dimIdx: number) => {
    if (dimIdx === n) {
      gridTs.push(combo.slice());
      return;
    }
    for (let i = 0; i < GRID_N; i += 1) {
      combo[dimIdx] = i / (GRID_N - 1);
      walkGrid(dimIdx + 1);
    }
  };
  walkGrid(0);

  let gridBestT = gridTs[0]!;
  let gridBestF = Infinity;
  const gridScored: Array<{ t: number[]; f: number }> = [];
  for (let gi = 0; gi < gridTs.length; gi += 1) {
    const t = gridTs[gi]!;
    const fv = objective.f(t);
    gridScored.push({ t, f: fv });
    if (fv < gridBestF) { gridBestF = fv; gridBestT = t.slice(); }
    if (gi % 256 === 0) progress('网格扫描', (gi / totalGrid) * 0.3, `网格 ${gi + 1}/${totalGrid}`);
    if (ctx.cancelled?.()) break;
  }
  const gridBestP = fromNorm(gridBestT, dims, base);
  attempts.push({
    id: labUid('att'),
    kind: 'grid',
    label: `确定性网格扫描 ${GRID_N}^${n}=${gridTs.length} 点（归一化盒）`,
    start: base,
    startObjective: objective.f(toNorm(base, dims)),
    iterations: gridTs.length,
    evaluations: objective.count,
    best: gridBestP,
    bestObjective: gridBestF,
    stopReason: ctx.cancelled?.() ? '网格扫描被取消令牌中断' : `网格完成：最优网格目标 ${gridBestF.toExponential(4)}`,
    trace: [[0, objective.f(toNorm(base, dims))], [gridTs.length, gridBestF]],
  });
  progress('网格扫描', 0.3, `网格最优 ${formatObj(gridBestF)}`);

  // ---- 阶段 2：组装多初值种子（网格优选去重 + 数据启发 + LCG） ----
  const seeds: StartSeed[] = [];
  const seen = new Set<string>();
  const tKey = (t: number[]) => t.map((v) => v.toFixed(3)).join(',');
  const addSeed = (label: string, kind: FitAttempt['kind'], t: number[]) => {
    const tc = t.map((v) => Math.min(1, Math.max(0, v)));
    const key = tKey(tc);
    if (seen.has(key)) return;
    seen.add(key);
    seeds.push({ label, kind, p: fromNorm(tc, dims, base) });
  };

  // 网格最优的前 6 个（归一化距离去重）
  gridScored.sort((a, b) => a.f - b.f);
  let picked = 0;
  for (const g of gridScored) {
    if (picked >= 6) break;
    const tooClose = seeds.some((s) => {
      const st = toNorm(s.p, dims);
      return Math.sqrt(st.reduce((sum, v, i) => sum + (v - (g.t[i] ?? 0)) ** 2, 0)) < 0.08;
    });
    if (!tooClose) {
      addSeed(`网格优选起点 #${picked + 1}`, 'multistart', g.t);
      picked += 1;
    }
  }
  // 数据启发
  const dataP = dataDrivenStart(spec, points);
  addSeed('数据启发：q=median|C-D|，r 网格最小化杆长离散', 'data-init', toNorm(dataP, dims));
  // 固定种子 LCG 多初值
  const rnd = makeLcg(0x4b415242); // 'KARB'
  for (let i = 0; i < 8; i += 1) {
    const t = dims.map(() => rnd());
    addSeed(`确定性随机初值 #${i + 1}（LCG 种子固定）`, 'multistart', t);
  }

  // ---- 阶段 3：逐起点 Nelder-Mead ----
  let globalBestT = gridBestT;
  let globalBestF = gridBestF;
  let anyCancelled = !!ctx.cancelled?.();
  seeds.forEach((seed, si) => {
    if (ctx.cancelled?.()) { anyCancelled = true; return; }
    const t0 = toNorm(seed.p, dims);
    const startF = objective.f(t0);
    const nm = nelderMead(t0, objective.f, ctx, { step: 0.1 });
    anyCancelled = anyCancelled || nm.cancelled;
    const bestP = fromNorm(nm.t, dims, base);
    attempts.push({
      id: labUid('att'),
      kind: seed.kind,
      label: seed.label,
      start: seed.p,
      startObjective: startF,
      iterations: nm.iterations,
      evaluations: nm.evaluations,
      best: bestP,
      bestObjective: nm.f,
      stopReason: nm.stopReason,
      trace: nm.trace,
    });
    if (nm.f < globalBestF) {
      globalBestF = nm.f;
      globalBestT = nm.t.slice();
    }
    progress('局部搜索', 0.3 + 0.5 * ((si + 1) / seeds.length), `已完成 ${si + 1}/${seeds.length} 个初值，当前最优目标 ${formatObj(globalBestF)}`);
  });

  // ---- 阶段 4：最优解紧抛光 ----
  let polishStop = '未执行抛光（任务已取消）';
  let polishIter = 0;
  let polishEval = 0;
  let polishTrace: Array<[number, number]> = [];
  if (!ctx.cancelled?.()) {
    const nm = nelderMead(globalBestT, objective.f, ctx, {
      step: 0.03, maxIter: 320, tol: 1e-10,
    });
    polishIter = nm.iterations;
    polishEval = nm.evaluations;
    polishTrace = nm.trace;
    polishStop = nm.stopReason;
    anyCancelled = anyCancelled || nm.cancelled;
    if (nm.f < globalBestF) {
      globalBestF = nm.f;
      globalBestT = nm.t.slice();
    }
    attempts.push({
      id: labUid('att'),
      kind: 'polish',
      label: '最优候选紧单纯形抛光（小步长、严容差）',
      start: fromNorm(globalBestT, dims, base),
      startObjective: globalBestF,
      iterations: polishIter,
      evaluations: polishEval,
      best: fromNorm(nm.t, dims, base),
      bestObjective: nm.f,
      stopReason: polishStop,
      trace: polishTrace,
    });
  }

  const params = clampParamsToBounds(fromNorm(globalBestT, dims, base), spec);
  const elapsedMs = performanceNow() - startedAt;

  // ---- 权威逐点核验 + 连续区间资格 ----
  const evaluated = evaluateAll(points, spec, params);
  const groups = groupErrors(evaluated.residuals);
  const evidence = analyzeInterval(spec.d, params, spec.sign, thetaLo, thetaHi);
  const qualification: QualificationRecord = {
    id: labUid('qual'),
    candidateId: '', // 下面回填
    obsVersionId: '', // 由 bindBundleToVersion / store 层回填
    createdAt: nowIso,
    evidence,
  };
  const status = classifyCandidate(evaluated.maxResidual, evaluated.geometryFailures, evidence, spec.E);
  const candidateId = labUid('cand');
  qualification.candidateId = candidateId;

  const stopReason = anyCancelled
    ? '拟合被取消令牌中止；以下为中止前最优候选（任务结果通常已被丢弃）'
    : `多初值拟合完成：${attempts.length} 段尝试（网格 + ${seeds.length} 初值局部搜索 + 抛光），` +
      `最优目标=${formatObj(globalBestF)}；${polishStop}`;

  const candidate: FitCandidate = {
    id: candidateId,
    obsVersionId: '', // 由 bundle 层按当前版本回填
    specSnapshot: JSON.parse(JSON.stringify(spec)) as CalibSpec,
    specFingerprint: specFingerprint(spec),
    criterion,
    huberDelta: spec.huberDelta,
    params,
    locks: { ...spec.locks },
    objective: criterion === 'sse' ? evaluated.sse : evaluated.huber,
    sse: evaluated.sse,
    huberLoss: evaluated.huber,
    maxResidual: evaluated.maxResidual,
    meanResidual: evaluated.meanResidual,
    mainMaxResidual: maxOf(groups.main),
    mainMeanResidual: meanOf(groups.main),
    outlierResidual: groups.outlier.length ? maxOf(groups.outlier) : null,
    pointCount: points.length,
    thetaRange: { lo: thetaLo, hi: thetaHi },
    perPoint: evaluated.residuals,
    attempts,
    stopReason,
    status,
    compliantByE: evaluated.maxResidual <= spec.E + 1e-12 && evaluated.geometryFailures === 0,
    qualificationId: qualification.id,
    createdAt: nowIso,
    elapsedMs: Math.round(elapsedMs * 100) / 100,
    historical: false,
    note: '数值拟合候选，未做全局最优证明；仅在通过硬 E 与连续解析资格时可确认',
  };
  progress('完成', 1, `候选状态：${status}；max e=${fmt(evaluated.maxResidual)}`);
  return { candidate, qualification };
}

function formatObj(v: number): string {
  if (!Number.isFinite(v)) return '∞';
  return v >= 1e4 || v < 1e-4 ? v.toExponential(3) : v.toFixed(6);
}
function fmt(v: number): string {
  return Number.isFinite(v) ? v.toFixed(4) : '∞';
}

/**
 * 运行双准则拟合（平方和 + Huber），两路都保留全部观测、共用同一硬 E
 * 与同一装配符号/锁长/界。同步执行（引擎本身很快），取消标志在迭代间生效。
 */
export function runFitBundle(
  spec: CalibSpec,
  points: ObsPoint[],
  ctx: FitRunContext = {},
  nowIso: string = new Date().toISOString(),
): FitBundle {
  const t0 = performanceNow();
  const sseRun = fitOne('sse', spec, points, ctx, nowIso);
  const huberCtx: FitRunContext = {
    cancelled: ctx.cancelled,
    onProgress: ctx.onProgress,
  };
  const huberRun = fitOne('huber', spec, points, huberCtx, nowIso);
  const cancelled = !!ctx.cancelled?.();
  return {
    sse: sseRun.candidate,
    huber: huberRun.candidate,
    qualifications: [sseRun.qualification, huberRun.qualification],
    cancelled,
    elapsedMs: Math.round((performanceNow() - t0) * 100) / 100,
  };
}

/** 把 bundle 的候选绑定到某个观测版本（id 关联回填）。 */
export function bindBundleToVersion(bundle: FitBundle, obsVersionId: string): FitBundle {
  for (const c of [bundle.sse, bundle.huber]) {
    c.obsVersionId = obsVersionId;
    const q = bundle.qualifications.find((q) => q.candidateId === c.id);
    if (q) q.obsVersionId = obsVersionId;
  }
  return bundle;
}

/** 浏览器/Node 都可用的毫秒时钟（测试环境 performance 全局存在于 Node 18+）。 */
function performanceNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}
