import { afterEach, expect, it, vi } from "vitest";
import type { ConversationSnapshot } from "@axis/core";
import type { WorkspaceAgentView } from "../src/shared/agentWorkspaceApi";
import { cacheConversation, readConversationCache } from "../src/features/work/conversationCache";
afterEach(() => vi.unstubAllGlobals());

it("keeps messages in the offline cache despite hundreds of later diagnostics and resets each truncated cursor", () => {
  const values: Record<string, string> = {};
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values[key] ?? null,
    setItem: (key: string, value: string) => { values[key] = value; },
    removeItem: (key: string) => { delete values[key]; },
  });
  const items = Array.from({ length: 400 }, (_, i) => ({
    id: String(i + 1), agentId: "agent", kind: i < 150 ? "assistant" : "terminal",
    text: `内容 ${i + 1}`, sequence: i + 1, createdAt: i + 1, updatedAt: i + 1,
  }));
  const snapshot: ConversationSnapshot = { items, sequence: 400, before: 1, diagnosticsBefore: 151, hasMore: false, hasMoreDiagnostics: false, runs: [], messages: [] };
  cacheConversation("alice", { id: "agent", mode: "codex" } as WorkspaceAgentView, snapshot, items);
  const cached = readConversationCache("alice", "agent")!.snapshot;
  expect(cached.items.filter(i => i.kind === "assistant")).toHaveLength(100);
  expect(cached.items.filter(i => i.kind === "terminal")).toHaveLength(100);
  expect(cached).toMatchObject({ before: 51, diagnosticsBefore: 301, hasMore: true, hasMoreDiagnostics: true });
  expect(readConversationCache("bob", "agent")).toBeUndefined();
});
