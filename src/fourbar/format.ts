/** 四杆标定室显示格式化小工具。 */
export function fmt(v: number | null | undefined, digits = 4): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '∞';
  return v.toFixed(digits);
}

export function fmtSigned(v: number, digits = 4): string {
  if (!Number.isFinite(v)) return '∞';
  return `${v >= 0 ? '+' : ''}${v.toFixed(digits)}`;
}

export function fmtParams(p: { r: number; l: number; q: number }, digits = 4): string {
  return `r=${fmt(p.r, digits)}  l=${fmt(p.l, digits)}  q=${fmt(p.q, digits)}`;
}

export const STATUS_CN: Record<string, { text: string; cls: string }> = {
  compliant: { text: '合规可确认', cls: 'ok' },
  'rejected-e': { text: '超硬误差 E', cls: 'bad' },
  'rejected-qualification': { text: '连续资格不通过', cls: 'warn' },
  failed: { text: '求解失败/几何不可解', cls: 'bad' },
};

export const CRITERION_CN: Record<string, string> = {
  sse: '平方残差和 SSE',
  huber: 'Huber（δ 声明）',
};
