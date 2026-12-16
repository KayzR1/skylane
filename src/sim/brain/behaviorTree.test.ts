import { describe, expect, it } from 'vitest';
import { makeCtx } from '../testUtils';
import { Action, BehaviorTree, Condition, Selector, Sequence, Status, type Status as S } from './behaviorTree';

/** An action that returns a scripted status and counts its ticks. */
function scripted(name: string, statuses: S[]) {
  let k = 0;
  const node = new Action(name, () => {
    node.ticks++;
    return statuses[Math.min(k++, statuses.length - 1)];
  }) as Action & { ticks: number };
  node.ticks = 0;
  return node;
}

describe('behaviour tree', () => {
  it('Condition maps a predicate to SUCCESS/FAILURE', () => {
    const ctx = makeCtx();
    let flag = true;
    const t = new BehaviorTree(new Condition('c', () => flag));
    expect(t.tick(ctx)).toBe(Status.Success);
    flag = false;
    expect(t.tick(ctx)).toBe(Status.Failure);
  });

  it('Sequence succeeds only if all children succeed, and stops at first failure', () => {
    const ctx = makeCtx();
    const a = scripted('a', [Status.Success]);
    const b = scripted('b', [Status.Failure]);
    const c = scripted('c', [Status.Success]);
    const t = new BehaviorTree(new Sequence('seq', [a, b, c]));
    expect(t.tick(ctx)).toBe(Status.Failure);
    expect(c.ticks).toBe(0);

    const t2 = new BehaviorTree(
      new Sequence('seq', [scripted('x', [Status.Success]), scripted('y', [Status.Success])]),
    );
    expect(t2.tick(ctx)).toBe(Status.Success);
  });

  it('memory Sequence resumes at the running child', () => {
    const ctx = makeCtx();
    const a = scripted('a', [Status.Success]);
    const b = scripted('b', [Status.Running, Status.Running, Status.Success]);
    const t = new BehaviorTree(new Sequence('seq', [a, b]));
    expect(t.tick(ctx)).toBe(Status.Running);
    expect(t.tick(ctx)).toBe(Status.Running);
    expect(t.tick(ctx)).toBe(Status.Success);
    expect(a.ticks).toBe(1); // not re-ticked while b was running
    expect(b.ticks).toBe(3);
  });

  it('reactive Sequence (memory: false) re-checks earlier children', () => {
    const ctx = makeCtx();
    const a = scripted('a', [Status.Success]);
    const b = scripted('b', [Status.Running]);
    const t = new BehaviorTree(new Sequence('seq', [a, b], { memory: false }));
    t.tick(ctx);
    t.tick(ctx);
    expect(a.ticks).toBe(2);
  });

  it('memory is per agent', () => {
    const ctx = makeCtx();
    const a = scripted('a', [Status.Success]);
    const b = new Action('b', () => Status.Running);
    const t = new BehaviorTree(new Sequence('seq', [a, b]));
    ctx.i = 0;
    t.tick(ctx);
    ctx.i = 1;
    t.tick(ctx); // agent 1 starts from the beginning
    expect(a.ticks).toBe(2);
  });

  it('Selector returns the first non-failure child', () => {
    const ctx = makeCtx();
    const a = scripted('a', [Status.Failure]);
    const b = scripted('b', [Status.Running]);
    const c = scripted('c', [Status.Success]);
    const t = new BehaviorTree(new Selector('sel', [a, b, c]));
    expect(t.tick(ctx)).toBe(Status.Running);
    expect(c.ticks).toBe(0);
    const t2 = new BehaviorTree(new Selector('sel', [scripted('x', [Status.Failure])]));
    expect(t2.tick(ctx)).toBe(Status.Failure);
  });

  it('Selector preempts and halts a lower-priority running branch', () => {
    const ctx = makeCtx();
    let urgent = false;
    const step1 = scripted('step1', [Status.Success]);
    const step2 = new Action('step2', () => Status.Running);
    const low = new Sequence('low', [step1, step2]);
    const high = new Sequence('high', [
      new Condition('urgent?', () => urgent),
      new Action('handle', () => Status.Running),
    ]);
    const t = new BehaviorTree(new Selector('root', [high, low]));

    t.tick(ctx); // low: step1 ok, step2 running
    expect(t.pathOf(ctx.s.btState[0])).toBe('root > low > step2');
    urgent = true;
    t.tick(ctx);
    expect(t.pathOf(ctx.s.btState[0])).toBe('root > high > handle');
    urgent = false;
    // high's memory sequence is still running "handle" — it doesn't re-check.
    t.tick(ctx);
    expect(t.pathOf(ctx.s.btState[0])).toBe('root > high > handle');
    expect(step1.ticks).toBe(1);
  });

  it('halted branch restarts from its first child', () => {
    const ctx = makeCtx();
    let urgent = false;
    const step1 = scripted('step1', [Status.Success]);
    const low = new Sequence('low', [step1, new Action('step2', () => Status.Running)]);
    const high = new Sequence('high', [new Condition('urgent?', () => urgent), scripted('h', [Status.Success])]);
    const t = new BehaviorTree(new Selector('root', [high, low]));
    t.tick(ctx);
    urgent = true;
    t.tick(ctx); // high completes; low halted
    urgent = false;
    t.tick(ctx); // low restarts: step1 runs again
    expect(step1.ticks).toBe(2);
  });

  it('Action enter() fires once per activation', () => {
    const ctx = makeCtx();
    let enters = 0;
    let n = 0;
    const act = new Action('act', {
      enter: () => enters++,
      tick: () => (++n % 3 === 0 ? Status.Success : Status.Running),
    });
    const t = new BehaviorTree(new Sequence('seq', [act]));
    for (let k = 0; k < 6; k++) t.tick(ctx);
    expect(enters).toBe(2);
  });

  it('builds readable paths and rejects reused nodes', () => {
    const leaf = new Action('Cruise', () => Status.Running);
    const t = new BehaviorTree(new Selector('Root', [new Sequence('Mission', [leaf])]));
    expect(t.pathOf(leaf.id)).toBe('Root > Mission > Cruise');
    expect(() => new BehaviorTree(new Sequence('again', [leaf]))).toThrow();
  });
});
