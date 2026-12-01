import { describe, it, expect } from 'vitest';
import { AxisStore } from '../src/store';
import { priorityOf } from '@axis/core';

describe('numeric priority persistence and quadrant independence', () => {
  it('preserves quadrant flags when changing rank, across undo and export/import', () => {
    const store = new AxisStore('priority');
    const task = store.createTask({ title: 'Legacy', priority: 'P2' });
    store.stopUndoCapture();
    store.setTaskPriority(task.id, 9);
    expect(store.getData().tasks[0]).toMatchObject({ priority: 9, important: false, urgent: true });
    store.undo();
    expect(store.getData().tasks[0]).toMatchObject({ priority: 'P2', important: false, urgent: true });
    store.redo();
    store.updateTask(task.id, { important: true, urgent: false });
    expect(store.getData().tasks[0]).toMatchObject({ priority: 9, important: true, urgent: false });
    const copy = new AxisStore('copy');
    copy.importJSON(store.exportJSON());
    expect(priorityOf(copy.getData().tasks[0]!)).toBe(9);
    store.destroy(); copy.destroy();
  });
  it('freezes legacy effective rank when a quadrant changes and batches numeric ranks independently', () => {
    const store = new AxisStore('priority');
    const legacy = store.createTask({ title: 'Legacy', priority: 'P1' });
    const fresh = store.createTask({ title: 'Fresh' });
    store.updateTask(legacy.id, { important: false, urgent: true });
    expect(store.getData().tasks.find(t => t.id === legacy.id)).toMatchObject({ priority: 7, important: false, urgent: true });
    store.setTaskBatch([legacy.id, fresh.id], { priority: 2 });
    expect(store.getData().tasks.find(t => t.id === legacy.id)).toMatchObject({ priority: 2, urgent: true });
    expect(store.getData().tasks.find(t => t.id === fresh.id)).toMatchObject({ priority: 2, urgent: false });
    for (const value of [0, 11, 2.5]) expect(() => store.updateTask(fresh.id, { priority: value as 1 })).toThrow();
    store.destroy();
  });
});
