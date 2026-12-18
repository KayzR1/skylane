/**
 * Brain registry: maps a profile's `brain` field to its implementation.
 * The engine only ever goes through this table.
 */
import type { BrainKind } from '../../profiles';
import type { BrainModule } from './common';
import { deliveryBrain } from './delivery';
import { heliBrain } from './heli';
import { hobbyistBrain } from './hobbyist';
import { rogueBrain } from './rogue';

export type { BrainModule } from './common';

export const BRAINS: Record<BrainKind, BrainModule> = {
  delivery: deliveryBrain,
  hobbyist: hobbyistBrain,
  heli: heliBrain,
  rogue: rogueBrain,
};
