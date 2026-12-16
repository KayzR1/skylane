/**
 * Brain registry: maps a profile's `brain` field to its implementation.
 * The engine only ever goes through this table.
 */
import type { BrainKind } from '../../profiles';
import type { BrainModule } from './common';
import { deliveryBrain } from './delivery';
import { heliBrain } from './heli';
import { hobbyistBrain } from './hobbyist';
import { inspectionBrain } from './inspection';
import { medicalBrain } from './medical';
import { unauthorizedBrain } from './unauthorized';
import { sarTeamBrain } from './sarTeam';
import { surveyBrain } from './survey';

export type { BrainModule } from './common';

export const BRAINS: Record<BrainKind, BrainModule> = {
  delivery: deliveryBrain,
  medical: medicalBrain,
  sarTeam: sarTeamBrain,
  inspection: inspectionBrain,
  survey: surveyBrain,
  hobbyist: hobbyistBrain,
  heli: heliBrain,
  unauthorized: unauthorizedBrain,
};
