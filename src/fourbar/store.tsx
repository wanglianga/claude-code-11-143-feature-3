/**
 * 四杆标定室中央仓库（React useReducer + Context，独立于齿轮台 store）。
 *
 * 分离保存（题目硬性要求）：
 *   - doc.spec / doc.obsVersions：输入规格与不可变观测版本（拖点生成新版本，原描点不覆盖）；
 *   - doc.candidates：拟合候选（含初值、尝试轨迹、逐点残差、状态），旧版本/旧规格候选标 historical；
 *   - doc.qualifications：连续角区解析资格记录，按 candidateId 关联；
 *   - doc.confirmed：确认后生成的独立可播放机构快照。
 *
 * 异步拟合用单调 epoch 令牌守卫：取消、改规格、拖点、载入/导入新文档都会
 * 推进 epoch；旧求解即使晚到，也因令牌/观测版本/规格指纹三重核对被丢弃，
 * 绝不可能把装配支换成别的符号。播放暂停是播放器本地状态，不经过本仓库。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from 'react';
import { runFitBundle, type FitBundle } from './fit';
import { specFingerprint } from './geometry';
import { labDocGet, labDocPut } from './labDb';
import {
  createPresetDocument,
  downloadJson,
  exportDocumentJson,
  importLabDocumentText,
  verifyDocument,
  type ImportResult,
} from './document';
import { labUid, type PresetKind } from './presets';
import { DOC_FORMAT } from './document';
import type {
  CalibSpec,
  ConfirmedMechanism,
  CriterionKind,
  FitJobState,
  FitCandidate,
  ImportVerification,
  LabDocument,
  ObsPoint,
  ObservationVersion,
} from './types';

export interface FourBarState {
  doc: LabDocument;
  job: FitJobState;
  hydrated: boolean;
}

export type FourBarAction =
  | { type: 'HYDRATE'; doc: LabDocument }
  | { type: 'SPEC_REPLACE'; spec: CalibSpec }
  | { type: 'SET_CRITERION'; criterion: CriterionKind }
  | { type: 'COMMIT_DRAG'; version: ObservationVersion; pointId: string }
  | { type: 'SELECT_CANDIDATE'; id: string | null }
  | { type: 'SELECT_POINT'; id: string | null }
  | { type: 'FIT_START'; token: number }
  | { type: 'FIT_PROGRESS'; token: number; phase: string; progress: number; message: string }
  | {
      type: 'FIT_DONE';
      token: number;
      bundle: FitBundle;
      obsVersionId: string;
      specKey: string;
    }
  | { type: 'FIT_CANCEL' }
  | { type: 'CONFIRM'; candidateId: string }
  | { type: 'LOAD_DOC'; doc: LabDocument; token: number }
  | { type: 'SET_VERIFICATION'; verification: ImportVerification };

const idleJob: FitJobState = { token: 0, status: 'idle', phase: '', progress: 0, message: '' };

export function createFourBarState(kind: PresetKind = 'standard'): FourBarState {
  return { doc: createPresetDocument(kind), job: { ...idleJob }, hydrated: false };
}

function markAllHistorical(candidates: FitCandidate[]): FitCandidate[] {
  return candidates.map((c) => ({ ...c, historical: true }));
}

function reducer(state: FourBarState, action: FourBarAction): FourBarState {
  switch (action.type) {
    case 'HYDRATE':
      return { ...state, doc: action.doc, hydrated: true };

    case 'SPEC_REPLACE': {
      // 规格（d/符号/界/E/δ/锁长）变化：旧候选依据的是旧规格快照，全部历史化。
      return {
        ...state,
        doc: {
          ...state.doc,
          spec: action.spec,
          candidates: markAllHistorical(state.doc.candidates),
          selectedCandidateId: null,
        },
      };
    }

    case 'SET_CRITERION': {
      // 仅切换活动准则：双准则候选已在同一轮拟合中产出，不使候选历史化。
      const spec: CalibSpec = { ...state.doc.spec, criterion: action.criterion };
      const curId = state.doc.currentObsId;
      const match =
        state.doc.candidates.find(
          (c) => c.obsVersionId === curId && c.criterion === action.criterion && !c.historical,
        ) ??
        state.doc.candidates.find(
          (c) => c.obsVersionId === curId && c.criterion === action.criterion,
        ) ??
        null;
      return {
        ...state,
        doc: { ...state.doc, spec, selectedCandidateId: match ? match.id : state.doc.selectedCandidateId },
      };
    }

    case 'COMMIT_DRAG':
      return {
        ...state,
        doc: {
          ...state.doc,
          obsVersions: [...state.doc.obsVersions, action.version],
          currentObsId: action.version.id,
          candidates: markAllHistorical(state.doc.candidates),
          selectedPointId: action.pointId,
          selectedCandidateId: null,
        },
      };

    case 'SELECT_CANDIDATE':
      return { ...state, doc: { ...state.doc, selectedCandidateId: action.id } };

    case 'SELECT_POINT':
      return { ...state, doc: { ...state.doc, selectedPointId: action.id } };

    case 'FIT_START':
      return {
        ...state,
        job: {
          token: action.token,
          status: 'running',
          phase: '排队',
          progress: 0,
          message: '开始双准则数值拟合（平方和 + Huber，均保留全部观测、共用硬 E）',
        },
      };

    case 'FIT_PROGRESS':
      if (state.job.token !== action.token) return state;
      return {
        ...state,
        job: { ...state.job, phase: action.phase, progress: action.progress, message: action.message },
      };

    case 'FIT_DONE': {
      if (state.job.token !== action.token) return state; // 旧任务晚到
      // 归属三重核对：候选必须属于当前观测版本且基于当前规格指纹。
      if (
        state.doc.currentObsId !== action.obsVersionId ||
        specFingerprint(state.doc.spec) !== action.specKey
      ) {
        return state;
      }
      // 引擎产出的候选 obsVersionId 留空，在入库的唯一收口处绑定到本次观测版本，
      // 否则新候选会被“当前版本”过滤排除、被当作历史候选而无法确认。
      const sse: FitCandidate = { ...action.bundle.sse, obsVersionId: action.obsVersionId };
      const huber: FitCandidate = { ...action.bundle.huber, obsVersionId: action.obsVersionId };
      const qualifications = action.bundle.qualifications.map((q) => ({
        ...q,
        obsVersionId: action.obsVersionId,
      }));
      const preferred = state.doc.spec.criterion === 'huber' ? huber : sse;
      return {
        ...state,
        doc: {
          ...state.doc,
          candidates: [...state.doc.candidates, sse, huber],
          qualifications: [...state.doc.qualifications, ...qualifications],
          selectedCandidateId: preferred.id,
        },
        job: {
          token: action.token,
          status: 'done',
          phase: '完成',
          progress: 1,
          message: `拟合完成（用时 ${action.bundle.elapsedMs} ms）：平方和候选「${sse.status}」、Huber 候选「${huber.status}」；未做全局最优证明`,
          lastFinishedAt: new Date().toISOString(),
        },
      };
    }

    case 'FIT_CANCEL':
      return {
        ...state,
        job: {
          ...state.job,
          status: 'cancelled',
          phase: '已取消',
          message: '拟合已取消：在途结果不采纳，装配符号与当前候选保持不变',
        },
      };

    case 'CONFIRM': {
      const c = state.doc.candidates.find((x) => x.id === action.candidateId);
      if (!c || c.historical || c.obsVersionId !== state.doc.currentObsId || c.status !== 'compliant') {
        return state;
      }
      const q = state.doc.qualifications.find((x) => x.id === c.qualificationId);
      if (!q || !q.evidence.pass) return state;
      const confirmed: ConfirmedMechanism = {
        id: labUid('mech'),
        candidateId: c.id,
        obsVersionId: c.obsVersionId,
        d: c.specSnapshot.d,
        sign: c.specSnapshot.sign,
        params: { ...c.params },
        range: { ...c.thetaRange },
        E: c.specSnapshot.E,
        confirmedAt: new Date().toISOString(),
        evidence: q.evidence,
      };
      return { ...state, doc: { ...state.doc, confirmed } };
    }

    case 'LOAD_DOC':
      return { ...state, doc: action.doc, job: { ...idleJob, token: action.token }, hydrated: true };

    case 'SET_VERIFICATION':
      return { ...state, doc: { ...state.doc, importVerification: action.verification } };

    default:
      return state;
  }
}

/** 纯 reducer 导出，便于测试。 */
export function fourBarReducer(state: FourBarState, action: FourBarAction): FourBarState {
  return reducer(state, action);
}

export interface FourBarApi {
  state: FourBarState;
  dispatch: React.Dispatch<FourBarAction>;
  requestFit: () => void;
  cancelFit: () => void;
  applySpec: (spec: CalibSpec) => void;
  setCriterion: (criterion: CriterionKind) => void;
  setLock: (key: 'r' | 'l' | 'q', value: number | null) => void;
  commitDrag: (pointId: string, x: number, y: number) => void;
  loadPreset: (kind: PresetKind) => void;
  importText: (text: string, fileName?: string) => ImportResult | null;
  exportDoc: () => void;
  reverify: () => void;
  confirmCandidate: (candidateId: string) => void;
  selectCandidate: (id: string | null) => void;
  selectPoint: (id: string | null) => void;
}

const FourBarContext = createContext<FourBarApi | null>(null);

const nextTick = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function FourBarProvider({
  children,
  initialState,
}: {
  children: ReactNode;
  initialState?: FourBarState;
}) {
  const [state, dispatch] = useReducer(reducer, initialState ?? createFourBarState());
  const stateRef = useRef(state);
  stateRef.current = state;
  const epochRef = useRef(0);

  // 首次挂载：从 IndexedDB 恢复整份文档；无存档则使用内置标准预设。
  useEffect(() => {
    if (initialState?.hydrated) return;
    if (typeof indexedDB === 'undefined') {
      dispatch({ type: 'HYDRATE', doc: stateRef.current.doc });
      return;
    }
    let cancelled = false;
    labDocGet<LabDocument>()
      .then((saved) => {
        if (cancelled) return;
        if (saved && saved.format === DOC_FORMAT && Array.isArray(saved.obsVersions)) {
          dispatch({ type: 'HYDRATE', doc: saved });
        } else {
          dispatch({ type: 'HYDRATE', doc: stateRef.current.doc });
        }
      })
      .catch(() => {
        if (!cancelled) dispatch({ type: 'HYDRATE', doc: stateRef.current.doc });
      });
    return () => {
      cancelled = true;
    };
    // 仅挂载时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 持久化整份文档（拟合轨迹/资格/确认机构都在其中）。
  useEffect(() => {
    if (!state.hydrated) return;
    void labDocPut(state.doc).catch(() => {
      /* 存储失败不阻断标定 */
    });
  }, [state.doc, state.hydrated]);

  /**
   * 启动一次双准则拟合。token 即 epoch：任何取消/取代都会推进 epoch，
   * 异步结果在落库前两次核对令牌，保证旧求解晚到也不改当前分支。
   */
  const startFit = useCallback((spec: CalibSpec, points: ObsPoint[], obsVersionId: string) => {
    const token = (epochRef.current += 1);
    dispatch({ type: 'FIT_START', token });
    void (async () => {
      await nextTick(40); // 先让“运行中”状态上屏
      if (epochRef.current !== token) return;
      const bundle = runFitBundle(
        spec,
        points,
        {
          cancelled: () => epochRef.current !== token,
          onProgress: (phase, progress, message) => {
            if (epochRef.current === token) {
              dispatch({ type: 'FIT_PROGRESS', token, phase, progress, message });
            }
          },
        },
      );
      // 让出一个事件循环：使计算期间排队的取消/拖点/改锁事件先落地并推进 epoch。
      await nextTick(0);
      if (epochRef.current !== token) return;
      dispatch({
        type: 'FIT_DONE',
        token,
        bundle,
        obsVersionId,
        specKey: specFingerprint(spec),
      });
    })();
  }, []);

  const requestFit = useCallback(() => {
    const doc = stateRef.current.doc;
    const version = doc.obsVersions.find((v) => v.id === doc.currentObsId) ?? doc.obsVersions[0];
    if (!version) return;
    startFit(doc.spec, version.points, version.id);
  }, [startFit]);

  const cancelFit = useCallback(() => {
    epochRef.current += 1;
    dispatch({ type: 'FIT_CANCEL' });
  }, []);

  const applySpec = useCallback(
    (spec: CalibSpec) => {
      const doc = stateRef.current.doc;
      const version = doc.obsVersions.find((v) => v.id === doc.currentObsId) ?? doc.obsVersions[0];
      dispatch({ type: 'SPEC_REPLACE', spec });
      if (version) startFit(spec, version.points, version.id);
    },
    [startFit],
  );

  const setCriterion = useCallback((criterion: CriterionKind) => {
    dispatch({ type: 'SET_CRITERION', criterion });
  }, []);

  const setLock = useCallback(
    (key: 'r' | 'l' | 'q', value: number | null) => {
      const doc = stateRef.current.doc;
      const spec: CalibSpec = { ...doc.spec, locks: { ...doc.spec.locks, [key]: value } };
      const version = doc.obsVersions.find((v) => v.id === doc.currentObsId) ?? doc.obsVersions[0];
      dispatch({ type: 'SPEC_REPLACE', spec });
      if (version) startFit(spec, version.points, version.id);
    },
    [startFit],
  );

  const commitDrag = useCallback(
    (pointId: string, x: number, y: number) => {
      const doc = stateRef.current.doc;
      const cur = doc.obsVersions.find((v) => v.id === doc.currentObsId) ?? doc.obsVersions[0];
      if (!cur) return;
      const now = new Date().toISOString();
      const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
      const version: ObservationVersion = {
        id: labUid('ver'),
        parentId: cur.id,
        createdAt: now,
        label: `拖点修订（基于 ${cur.label.slice(0, 18)}…）`,
        origin: 'drag',
        points: cur.points.map((p) =>
          p.id === pointId
            ? { ...p, x: round6(x), y: round6(y), note: `拖拽到 (${round6(x)}, ${round6(y)}) @ ${now}` }
            : p,
        ),
      };
      dispatch({ type: 'COMMIT_DRAG', version, pointId });
      startFit(doc.spec, version.points, version.id);
    },
    [startFit],
  );

  const loadPreset = useCallback((kind: PresetKind) => {
    const token = (epochRef.current += 1);
    dispatch({ type: 'LOAD_DOC', doc: createPresetDocument(kind), token });
  }, []);

  const importText = useCallback((text: string, fileName?: string): ImportResult | null => {
    const result = importLabDocumentText(text, fileName);
    if (!result.ok) return result;
    const token = (epochRef.current += 1);
    dispatch({ type: 'LOAD_DOC', doc: result.doc, token });
    return result;
  }, []);

  const exportDoc = useCallback(() => {
    downloadJson('fourbar-calibration.json', exportDocumentJson(stateRef.current.doc));
  }, []);

  const reverify = useCallback(() => {
    dispatch({ type: 'SET_VERIFICATION', verification: verifyDocument(stateRef.current.doc) });
  }, []);

  const confirmCandidate = useCallback((candidateId: string) => {
    dispatch({ type: 'CONFIRM', candidateId });
  }, []);

  const selectCandidate = useCallback((id: string | null) => dispatch({ type: 'SELECT_CANDIDATE', id }), []);
  const selectPoint = useCallback((id: string | null) => dispatch({ type: 'SELECT_POINT', id }), []);

  const api = useMemo<FourBarApi>(
    () => ({
      state,
      dispatch,
      requestFit,
      cancelFit,
      applySpec,
      setCriterion,
      setLock,
      commitDrag,
      loadPreset,
      importText,
      exportDoc,
      reverify,
      confirmCandidate,
      selectCandidate,
      selectPoint,
    }),
    [
      state, requestFit, cancelFit, applySpec, setCriterion, setLock, commitDrag,
      loadPreset, importText, exportDoc, reverify, confirmCandidate, selectCandidate, selectPoint,
    ],
  );

  return <FourBarContext.Provider value={api}>{children}</FourBarContext.Provider>;
}

export function useFourBar(): FourBarApi {
  const ctx = useContext(FourBarContext);
  if (!ctx) throw new Error('useFourBar 必须在 FourBarProvider 内使用');
  return ctx;
}
