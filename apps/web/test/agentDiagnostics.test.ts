import { expect, it } from "vitest";
import {
  agentDiagnostic,
  readableAgentLog,
  groupAgentDiagnostics,
  historicalConnectionDiagnostic,
} from "../src/features/work/agentDiagnostics";

it("renders colored CLI diagnostics and terminal hyperlinks as plain text without removing Chinese output", () => {
  const log =
    "\x1b[2m2026-11-27T02:58:07Z\x1b[0m \x1b[31mERROR\x1b[0m failed to refresh available models: request timed out\n中文";
  expect(agentDiagnostic(log)).toMatchObject({
    title: "模型列表连接超时",
    log: "2026-11-27T02:58:07Z ERROR failed to refresh available models: request timed out\n中文",
  });
  expect(
    readableAgentLog("\x1b]8;;https://example.com\x07文档\x1b]8;;\x07"),
  ).toBe("文档");
  expect(agentDiagnostic("Reconnecting... waiting for network").title).toBe(
    "Codex 正在等待网络恢复",
  );
  expect(agentDiagnostic("fatal: repository unavailable")).toMatchObject({
    log: "fatal: repository unavailable",
    hint: undefined,
  });
});

it('only folds old SSH failures after a later completed run, never current or unrelated failures', () => {
  const item = { kind: 'error', text: 'SSH 请求过多,请稍后重试', createdAt: 100, updatedAt: 110 };
  expect(historicalConnectionDiagnostic(item, 120)).toBe(true);
  expect(historicalConnectionDiagnostic(item, 0)).toBe(false);
  expect(historicalConnectionDiagnostic(item, 105)).toBe(false);
  expect(historicalConnectionDiagnostic(item, Number.NaN)).toBe(false);
  expect(historicalConnectionDiagnostic(item, Number.POSITIVE_INFINITY)).toBe(false);
  expect(historicalConnectionDiagnostic({ ...item, text: '代码执行失败' }, 120)).toBe(false);
});

it('groups repeated known diagnostics while retaining all raw entries and distinct unknown errors', () => {
  const logs = [
    { id: 'a', text: '2026-11-27 failed to refresh available models: request timed out' },
    { id: 'b', text: '2026-11-28 failed to refresh available models: request timed out' },
    { id: 'c', text: 'SSH 请求过多,请稍后重试' },
    { id: 'd', text: 'unknown failure A' },
    { id: 'e', text: 'unknown failure B' },
  ];
  const groups = groupAgentDiagnostics(logs);
  expect(groups).toHaveLength(4);
  expect(groups[0].items).toEqual(logs.slice(0, 2));
  expect(groups[1].title).toBe('SSH 操作暂时繁忙');
  expect(agentDiagnostic('SSH 执行排队超时，请稍后重试').hint).toContain('不是模型额度限制');
});
