/**
 * 四杆轨迹标定室领域模型。
 *
 * 数学约定（与题目一致）：
 *   固定铰 A=(0,0)、D=(d,0)，d 为用户给定的已知正数；
 *   驱动角 θ（弧度，有限、严格递增观测序列）；
 *   曲柄铰 B = r·(cosθ, sinθ)；
 *   动铰标记 C 的真实位置满足 |C-B|=l（连杆）、|C-D|=q（摇杆）；
 *   装配符号 s = sign(cross(D-B, C-B)) ∈ {+1,-1}，由用户显式声明，
 *   全部观测及其间连续角段必须保持同一符号，不允许逐点换根。
 *
 * 本模块与齿轮编排台完全独立：不依赖行星/凸轮，不读取 SVG 像素距离，
 * 所有结论都由解析几何与数值拟合给出。
 */

/** 有向装配符号：+1 = cross(D-B, C-B) > 0 的圆交根支。 */
export type AssemblySign = 1 | -1;

export type CriterionKind = 'sse' | 'huber';

export interface Vec2 {
  x: number;
  y: number;
}

/** 各杆长的正有限上下界（闭区间）。 */
export interface LengthBounds {
  r: [number, number];
  l: [number, number];
  q: [number, number];
}

/** 锁定杆长：null 表示该杆参与拟合；数值表示锁定到该长度（必须落在界内）。 */
export type LengthLocks = Record<'r' | 'l' | 'q', number | null>;

export interface Params3 {
  r: number;
  l: number;
  q: number;
}

/** 标定输入规格：d、装配符号、杆长界、统一硬误差 E、Huber 阈值 δ、准则与锁长。 */
export interface CalibSpec {
  d: number;
  sign: AssemblySign;
  bounds: LengthBounds;
  /** 统一硬上限：每个观测的欧氏拟合误差都必须 ≤ E 才可确认。 */
  E: number;
  /** Huber 损失阈值 δ（长度单位）；仅 criterion='huber' 时参与目标。 */
  huberDelta: number;
  criterion: CriterionKind;
  locks: LengthLocks;
}

/** 一个观测：驱动角 θ 与对应描出的动铰标记 C（世界坐标，与 A/D 同系）。 */
export interface ObsPoint {
  id: string;
  theta: number;
  x: number;
  y: number;
  /** 角色标记：预设中被拖错的偏点为 'outlier'，其余主体点为 'main'；用户数据可缺省。 */
  role?: 'main' | 'outlier';
  /** 备注（如“第 9 点横向拖偏 0.2”）。 */
  note?: string;
}

export type ObsOrigin = 'preset-standard' | 'preset-severe' | 'drag' | 'import' | 'manual';

/**
 * 观测版本（不可变追加）：拖标记、导入或载入预设都产生新版本；
 * 旧版本与旧候选保留，原描点永不被覆盖。
 */
export interface ObservationVersion {
  id: string;
  parentId: string | null;
  createdAt: string;
  label: string;
  origin: ObsOrigin;
  points: ObsPoint[];
}

/** 单个观测点上的完整核验结果（含两个圆交根与杆长残差）。 */
export interface PointResidual {
  pointId: string;
  theta: number;
  role?: 'main' | 'outlier';
  observed: Vec2;
  /** 候选参数下的曲柄铰位置 B。 */
  B: Vec2;
  /** 按声明符号选中的分支根 C*。 */
  Cstar: Vec2 | null;
  /** 另一个圆交根 C⁻（用于界面并排查看两圆候选）。 */
  Cother: Vec2 | null;
  /** 两圆几何状态。 */
  rootState: CircleState;
  /** 欧氏拟合误差 e = |C* - C_obs|；几何不可解时为 Infinity。 */
  residual: number;
  /** cross(D-B, C*-B) 的实际数值（符号应与 spec.sign 一致）。 */
  crossValue: number;
  /** 用“观测标记 C”代入候选 B 计算的叉积（核对描点自身所在支）。 */
  observedCrossValue: number;
  /** 杆长残差：|C_obs - B| - l（观测点相对候选连杆长的偏差）。 */
  linkLResidual: number;
  /** 杆长残差：|C_obs - D| - q。 */
  linkQResidual: number;
}

export type CircleState = 'two' | 'tangent' | 'disjoint' | 'centers-coincident' | 'coincident-circles';

/**
 * 连续角区 [thetaLo, thetaHi] 的解析可装配/无死点证据。
 * 用 a(θ)=|D-B|=sqrt(d²+r²-2dr cosθ) 的解析极值（端点 + sinθ=0 的 kπ 驻点）
 * 与三角形不等式给出严格边界，不用“几个采样点能解”代替整个角区。
 */
export interface IntervalEvidence {
  thetaLo: number;
  thetaHi: number;
  /** a(θ) 在区间上的最小/最大值。 */
  aMin: number;
  aMax: number;
  /** 取得 aMin/aMax 的解析角度（端点或 kπ）。 */
  aMinTheta: number[];
  aMaxTheta: number[];
  /** 外切裕度 (l+q) - aMax，必须严格为正。 */
  outerMargin: number;
  /** 内切裕度 aMin - |l-q|，必须严格为正。 */
  innerMargin: number;
  /** 区间内两圆交点高 h 的最小值（在 a 值域端点取得，凹函数端点最小）。 */
  minHeight: number;
  /** 区间内解析求出的相切角（a=l+q 或 a=|l-q| 的解）。 */
  tangentThetas: number[];
  /** B 与 D 在区间内是否重合（a=0，圆退化）。 */
  centerCoincident: boolean;
  /** 解析边界判定是否通过（严格不相切/不重合/不相交）。 */
  analyticPass: boolean;
  /** 补充的稠密数值符号核验（仅作佐证，闸门以解析证据为准）。 */
  denseSamples: number;
  denseMinAbsCross: number;
  denseSignOk: boolean;
  /** 总判定：解析通过且稠密符号一致。 */
  pass: boolean;
  /** 人类可读的判定/失败原因（中文）。 */
  reasons: string[];
}

/** 一次优化尝试（一个初值 → 局部搜索）的完整记录。 */
export interface FitAttempt {
  id: string;
  kind: 'grid' | 'data-init' | 'multistart' | 'polish';
  label: string;
  start: Params3;
  startObjective: number;
  iterations: number;
  evaluations: number;
  best: Params3;
  bestObjective: number;
  /** 收敛或停止原因。 */
  stopReason: string;
  /** 每轮 (迭代号, 当时最优目标值) 的稀疏轨迹，用于界面展示实际尝试。 */
  trace: Array<[number, number]>;
}

export type CandidateStatus =
  | 'compliant' // 逐点 e≤E、杆长在界内、连续区间资格通过
  | 'rejected-e' // 存在观测误差超过硬上限 E
  | 'rejected-qualification' // 逐点可解但连续角区未过解析资格
  | 'failed'; // 几何不可解/求解中止且无可用结果

/** 一个拟合候选（某观测版本 + 某准则 + 某锁长集合的产物）。 */
export interface FitCandidate {
  id: string;
  obsVersionId: string;
  /** 生成该候选时所用的完整规格快照（d/符号/界/E/δ/锁长），导入后独立核验靠它。 */
  specSnapshot: CalibSpec;
  /** 生成时所用 spec 的指纹（d/sign/bounds/E/δ/locks 的稳定哈希）。 */
  specFingerprint: string;
  criterion: CriterionKind;
  huberDelta: number;
  params: Params3;
  locks: LengthLocks;
  /** 优化目标值（SSE 或 Huber 总和）。 */
  objective: number;
  /** 同一组参数下的平方残差和（便于跨准则对照）。 */
  sse: number;
  /** 同一组参数下的 Huber 损失总和。 */
  huberLoss: number;
  maxResidual: number;
  meanResidual: number;
  /** 主体点（role!=='outlier'，缺省为除最后一点外）的最大/平均误差。 */
  mainMaxResidual: number;
  mainMeanResidual: number;
  /** 偏点（role==='outlier'，缺省最后一点）的误差；无偏点时为 null。 */
  outlierResidual: number | null;
  pointCount: number;
  thetaRange: { lo: number; hi: number };
  perPoint: PointResidual[];
  attempts: FitAttempt[];
  stopReason: string;
  status: CandidateStatus;
  /** 逐点硬 E 闸门（与准则无关）。 */
  compliantByE: boolean;
  /** 关联的连续资格记录 id（document.qualifications）。 */
  qualificationId: string | null;
  createdAt: string;
  elapsedMs: number;
  /** 观测版本或规格变化后，旧候选标记为历史（保留可查，不能再确认）。 */
  historical: boolean;
  /** 说明文字（如“求解被取消”“多初值中最优”）。 */
  note?: string;
}

/** 连续可动资格记录（与候选分开保存）。 */
export interface QualificationRecord {
  id: string;
  candidateId: string;
  obsVersionId: string;
  createdAt: string;
  evidence: IntervalEvidence;
}

/** 确认后生成的独立可播放机构（参数快照，与后续拖点/拟合隔离）。 */
export interface ConfirmedMechanism {
  id: string;
  candidateId: string;
  obsVersionId: string;
  d: number;
  sign: AssemblySign;
  params: Params3;
  range: { lo: number; hi: number };
  E: number;
  confirmedAt: string;
  evidence: IntervalEvidence;
}

/** 导入 JSON 的独立核验结论（恢复时原样展示，不隐藏失败）。 */
export interface ImportVerification {
  fileName?: string;
  importedAt: string;
  ok: boolean;
  errors: string[];
  /** 每个候选重算与存档值的对照。 */
  candidateChecks: Array<{
    candidateId: string;
    criterion: CriterionKind;
    obsVersionId: string;
    storedMax: number;
    recomputedMax: number;
    maxMismatch: number;
    storedStatus: CandidateStatus;
    recomputedStatus: CandidateStatus;
    qualificationPass: boolean | null;
    problems: string[];
  }>;
  /** 文档中缺失/无法核验的区间。 */
  unverifiedIntervals: string[];
}

/** 标定室完整文档（导出/导入/IndexedDB 的同一形态）。 */
export interface LabDocument {
  format: 'fourbar-calibration/v1';
  app: 'four-bar-trajectory-lab';
  createdAt: string;
  spec: CalibSpec;
  obsVersions: ObservationVersion[];
  currentObsId: string;
  candidates: FitCandidate[];
  qualifications: QualificationRecord[];
  confirmed: ConfirmedMechanism | null;
  selectedCandidateId: string | null;
  selectedPointId: string | null;
  importVerification: ImportVerification | null;
}

/** 拟合任务的界面状态。 */
export interface FitJobState {
  token: number;
  status: 'idle' | 'running' | 'done' | 'cancelled';
  phase: string;
  progress: number; // 0..1
  message: string;
  lastFinishedAt?: string;
}
