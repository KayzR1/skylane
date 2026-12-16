/**
 * Placeholder brain for drone types whose behaviour lands in later milestones.
 * The agent spawns at a depot and sits on the pad; the tree path makes the
 * TODO visible in the inspector.
 */
import { Action, BehaviorTree, Selector, Status } from '../behaviorTree';
import { type BrainModule, spawnAtDepot } from './common';

export function stubBrain(label: string): BrainModule {
  return {
    buildTree: () =>
      new BehaviorTree(
        new Selector('Root', [new Action(`TODO: ${label} brain`, () => Status.Running)]),
      ),
    spawn: spawnAtDepot,
  };
}
