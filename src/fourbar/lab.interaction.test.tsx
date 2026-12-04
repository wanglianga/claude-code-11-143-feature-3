// @vitest-environment jsdom
/**
 * 标定室 DOM 交互测试（jsdom）：用真实 React DOM 事件与定时器验证
 * 预设切换、异步拟合完成、取消令牌、准则切换、锁长重拟合、确认与播放链路。
 * 几何/算法正确性由 node 环境的纯函数测试覆盖，这里只验证装配与接线。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FourBarProvider } from './store';
import { FourBarLab } from '../components/FourBarLab';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function mountLab(): HTMLElement {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <FourBarProvider>
        <FourBarLab />
      </FourBarProvider>,
    );
  });
  return container;
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement {
  const btns = Array.from(host.querySelectorAll('button'));
  const found = btns.find((b) => (b.textContent ?? '').includes(text));
  if (!found) {
    throw new Error(`找不到按钮「${text}」；现有：${btns.map((b) => (b.textContent ?? '').trim().slice(0, 24)).join(' | ')}`);
  }
  return found;
}

function click(host: HTMLElement, text: string) {
  const btn = buttonByText(host, text);
  act(() => {
    btn.click();
  });
}

async function flush(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  if (container) {
    container.remove();
    container = null;
  }
});

describe('四杆标定室 DOM 交互', () => {
  it('挂载即渲染标准预设的合规候选；切换强拖点案例出现未完成横幅，切回后消失', () => {
    const host = mountLab();
    expect(host.textContent).toContain('四杆轨迹标定室');
    expect(host.textContent).toContain('合规可确认');

    click(host, '载入强拖点失败案例');
    expect(host.textContent).toContain('未完成状态');
    expect(host.textContent).toContain('候选状态为「rejected-e」');
    // 强拖点下确认按钮禁用
    const confirmBtn = buttonByText(host, '确认候选，生成独立可播放机构');
    expect(confirmBtn.disabled).toBe(true);

    click(host, '载入标准标定数据');
    expect(host.textContent).not.toContain('未完成状态');
    expect(host.textContent).toContain('合规可确认');
  });

  it('点击运行后异步拟合完成并写入过程结论；立即取消则结果不落地', async () => {
    const host = mountLab();
    click(host, '运行双准则拟合（SSE + Huber）');
    // 立刻取消（40ms 延迟窗口内）
    click(host, '取消拟合');
    await flush(400);
    expect(host.textContent).toContain('拟合已取消');
    expect(host.textContent).not.toContain('拟合完成（用时');

    // 再次运行并等待完整异步链路
    click(host, '运行双准则拟合（SSE + Huber）');
    await flush(2000);
    expect(host.textContent).toContain('拟合完成（用时');
    expect(host.textContent).toContain('多初值拟合完成');
    // 新候选仍全部固定正支（逐点表 cross 同支）
    expect(host.textContent).toContain('✓ 同支');
  });

  it('切换 Huber 准则、锁定 r=1 重拟合、确认生成机构并可播放/暂停', async () => {
    const host = mountLab();

    // 切换活动准则
    const select = host.querySelector('select[aria-label="拟合准则"]') as HTMLSelectElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(select, 'huber');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(select.value).toBe('huber');

    // 勾选 r 锁（表单初值为界中值 1）→ 立即以 r=1 重拟合
    const rLock = host.querySelectorAll('.lab-lock input[type="checkbox"]')[0] as HTMLInputElement;
    act(() => {
      rLock.click();
    });
    const rValue = host.querySelector('input[aria-label="锁定 r 的值"]') as HTMLInputElement;
    expect(rValue.disabled).toBe(false);
    expect(rValue.value).toBe('1');
    await flush(2000);
    expect(host.textContent).toContain('拟合完成（用时');
    // 回归：用户触发的拟合候选必须绑定当前观测版本，出现在对照表而非仅历史列表
    const compareText = host.querySelector('.lab-compare-table')?.textContent ?? '';
    expect(compareText).toContain('1.000'); // 锁定 r=1 的两路候选（对照表 3 位小数）
    expect(compareText).toContain('合规可确认');

    // 确认当前 Huber+锁 r 候选
    const confirmBtn = buttonByText(host, '确认候选，生成独立可播放机构');
    expect(confirmBtn.disabled).toBe(false);
    click(host, '确认候选，生成独立可播放机构');
    expect(host.textContent).toContain('已生成于');

    // 播放 → 按钮变暂停；暂停后不报错
    click(host, '播放');
    await flush(250);
    expect(buttonByText(host, '暂停')).toBeTruthy();
    click(host, '暂停');
  });
});
