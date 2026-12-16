/**
 * A minimal, allocation-free behaviour-tree runtime designed for SoA agents.
 *
 * Tree *structure* is shared: one tree instance per brain type serves every
 * agent of that type. All per-agent progress lives in the SoA state:
 *   - `state.btMem[i * BT_MEM_SLOTS + node.memSlot]` holds node memory
 *     (e.g. which child a memory Sequence is currently on);
 *   - `state.btState[i]` holds the id of the leaf most recently ticked, from
 *     which `BehaviorTree.pathOf()` reconstructs "Root > Mission > Cruise".
 *
 * Node semantics (standard BT conventions):
 *   Sequence  — ticks children in order; FAILURE on first failure, RUNNING on
 *               first running child, SUCCESS if all succeed. With `memory`
 *               (default) it resumes at the running child on the next tick
 *               instead of re-checking earlier children.
 *   Selector  — ticks children in priority order; returns the first non-FAILURE
 *               result. It is *reactive*: higher-priority children are
 *               re-evaluated every tick, and when one takes over, the
 *               lower-priority branches are halted (their memory cleared).
 *   Condition — SUCCESS if the predicate holds, else FAILURE. Never RUNNING.
 *   Action    — runs a function returning any status. An optional `enter`
 *               hook fires the first time the action is ticked after being
 *               idle (useful to pick a target or start a timer).
 */
import { BT_MEM_SLOTS } from '../state';
import type { AgentCtx } from '../world';

export const Status = {
  Success: 0,
  Failure: 1,
  Running: 2,
} as const;
export type Status = (typeof Status)[keyof typeof Status];

export const STATUS_NAME = ['SUCCESS', 'FAILURE', 'RUNNING'] as const;

export abstract class BTNode {
  /** Unique id within its tree (assigned by BehaviorTree). */
  id = -1;
  /** Index into the per-agent memory block, or -1 if stateless. */
  memSlot = -1;
  parent: BTNode | null = null;
  readonly name: string;
  readonly children: readonly BTNode[];

  constructor(name: string, children: readonly BTNode[] = []) {
    this.name = name;
    this.children = children;
  }

  /** Whether this node needs a byte of per-agent memory. */
  needsMemory(): boolean {
    return false;
  }

  abstract tick(ctx: AgentCtx): Status;

  /** Clear this subtree's per-agent memory ("halt"). */
  reset(ctx: AgentCtx): void {
    if (this.memSlot >= 0) ctx.s.btMem[ctx.i * BT_MEM_SLOTS + this.memSlot] = 0;
    for (const c of this.children) c.reset(ctx);
  }

  protected getMem(ctx: AgentCtx): number {
    return ctx.s.btMem[ctx.i * BT_MEM_SLOTS + this.memSlot];
  }

  protected setMem(ctx: AgentCtx, v: number): void {
    ctx.s.btMem[ctx.i * BT_MEM_SLOTS + this.memSlot] = v;
  }
}

export class Sequence extends BTNode {
  readonly memory: boolean;

  constructor(name: string, children: readonly BTNode[], opts: { memory?: boolean } = {}) {
    super(name, children);
    this.memory = opts.memory ?? true;
  }

  override needsMemory(): boolean {
    return this.memory;
  }

  tick(ctx: AgentCtx): Status {
    const start = this.memory ? this.getMem(ctx) : 0;
    for (let c = start; c < this.children.length; c++) {
      const st = this.children[c].tick(ctx);
      if (st === Status.Running) {
        if (this.memory) this.setMem(ctx, c);
        return st;
      }
      if (st === Status.Failure) {
        this.reset(ctx);
        return st;
      }
    }
    this.reset(ctx);
    return Status.Success;
  }
}

export class Selector extends BTNode {
  tick(ctx: AgentCtx): Status {
    for (let c = 0; c < this.children.length; c++) {
      const st = this.children[c].tick(ctx);
      if (st !== Status.Failure) {
        // Halt lower-priority branches that may have been running.
        for (let k = c + 1; k < this.children.length; k++) this.children[k].reset(ctx);
        return st;
      }
    }
    return Status.Failure;
  }
}

export class Condition extends BTNode {
  private readonly pred: (ctx: AgentCtx) => boolean;

  constructor(name: string, pred: (ctx: AgentCtx) => boolean) {
    super(name);
    this.pred = pred;
  }

  tick(ctx: AgentCtx): Status {
    ctx.s.btState[ctx.i] = this.id;
    return this.pred(ctx) ? Status.Success : Status.Failure;
  }
}

export type ActionSpec = {
  /** Called on the first tick after the action was idle. */
  enter?: (ctx: AgentCtx) => void;
  /** Called every tick while active (including the first, after `enter`). */
  tick: (ctx: AgentCtx) => Status;
};

export class Action extends BTNode {
  private readonly spec: ActionSpec;

  constructor(name: string, spec: ActionSpec | ((ctx: AgentCtx) => Status)) {
    super(name);
    this.spec = typeof spec === 'function' ? { tick: spec } : spec;
  }

  override needsMemory(): boolean {
    return this.spec.enter !== undefined;
  }

  tick(ctx: AgentCtx): Status {
    ctx.s.btState[ctx.i] = this.id;
    if (this.spec.enter && this.getMem(ctx) === 0) {
      this.setMem(ctx, 1);
      this.spec.enter(ctx);
    }
    const st = this.spec.tick(ctx);
    if (st !== Status.Running && this.memSlot >= 0) this.setMem(ctx, 0);
    return st;
  }
}

/** Owns a node graph, assigns ids/memory slots, and answers introspection queries. */
export class BehaviorTree {
  readonly root: BTNode;
  readonly nodes: BTNode[] = [];
  private readonly paths: string[] = [];

  constructor(root: BTNode) {
    this.root = root;
    let mem = 0;
    const visit = (n: BTNode, parent: BTNode | null) => {
      if (n.id !== -1) throw new Error(`BT node "${n.name}" is used twice; build a new instance`);
      n.id = this.nodes.length;
      n.parent = parent;
      if (n.needsMemory()) n.memSlot = mem++;
      this.nodes.push(n);
      for (const c of n.children) visit(c, n);
    };
    visit(root, null);
    if (mem > BT_MEM_SLOTS) {
      throw new Error(`Behaviour tree needs ${mem} memory slots; BT_MEM_SLOTS is ${BT_MEM_SLOTS}`);
    }
    // Precompute human-readable paths so introspection is free at runtime.
    for (const n of this.nodes) {
      const names: string[] = [];
      for (let p: BTNode | null = n; p; p = p.parent) names.push(p.name);
      this.paths[n.id] = names.reverse().join(' > ');
    }
  }

  tick(ctx: AgentCtx): Status {
    return this.root.tick(ctx);
  }

  /** Clear all per-agent memory (used on spawn). */
  reset(ctx: AgentCtx): void {
    this.root.reset(ctx);
    ctx.s.btState[ctx.i] = 0;
  }

  /** "Root > Mission > Cruise" for a node id. */
  pathOf(nodeId: number): string {
    return this.paths[nodeId] ?? '?';
  }
}
