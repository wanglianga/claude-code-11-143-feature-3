/**
 * React 层冒烟：用 renderToString 在 Node 下真实渲染整棵组件树，
 * 验证求解结论、冲突、自由量与模拟帧表都能正确到达界面（无需浏览器环境）。
 */
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createInitialState, storeReducer, StoreProvider } from './store/store';
import { App } from './App';
import {
  presetClosureImpossible,
  presetClosureStaticOnly,
  presetDemoChain,
  presetLongChain,
} from './engine/presets';

function stateFor(project: ReturnType<typeof presetDemoChain>) {
  let s = createInitialState();
  s = storeReducer(s, { type: 'DRAFT_REPLACE', project });
  s = storeReducer(s, { type: 'APPLY' });
  return { ...s, hydrated: true };
}

function render(initialState: ReturnType<typeof createInitialState>) {
  // React SSR 会在相邻表达式间插入注释节点，断言前统一剔除
  return renderToString(
    <StoreProvider initialState={initialState}>
      <App />
    </StoreProvider>,
  ).replace(/<!--.*?-->/g, '');
}

describe('App 渲染冒烟', () => {
  it('演示链：界面出现 B=-1/2、C=-2 与具备启动资格', () => {
    const html = render(stateFor(presetDemoChain()));
    expect(html).toContain('齿轮传动编排台');
    expect(html).toContain('-1/2');
    expect(html).toContain('-2');
    expect(html).toContain('具备启动资格');
  });

  it('完全无解闭环：冲突展示且采用被整次拒绝', () => {
    const html = render(stateFor(presetClosureImpossible()));
    expect(html).toContain('整次拒绝');
    expect(html).toContain('常数矛盾');
  });

  it('长链孤轮：界面明确提示未约束自由量', () => {
    const html = render(stateFor(presetLongChain()));
    expect(html).toContain('未约束自由量');
    expect(html).toContain('wG');
  });

  it('仅能静止闭环：界面标注闭环锁死', () => {
    const html = render(stateFor(presetClosureStaticOnly()));
    expect(html).toContain('闭环锁死');
  });

  it('启动模拟后渲染有理帧表，且快照与草稿隔离', () => {
    let s = stateFor(presetDemoChain());
    s = storeReducer(s, { type: 'SIM_START', stepText: '1/2' });
    s = storeReducer(s, { type: 'SIM_TICK' });
    s = storeReducer(s, { type: 'SIM_TICK' });
    const html = render(s);
    expect(html).toContain('帧表');
    // t=1 时 C 的不回绕角为 -2 圈，屏幕角对 1 取余为 0
    expect(html).toContain('-2 / 0');
    expect(html).toContain('启动快照');
  });
});
