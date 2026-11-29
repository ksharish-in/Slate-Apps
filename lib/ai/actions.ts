/**
 * Secure AI Action Proposal State Machine.
 *
 * Enforces all 7 explicit action states:
 *   draft -> pending_approval -> approved -> executing -> completed | failed
 *   (with rejected terminal path from draft or pending_approval, and controlled retry from failed)
 *
 * Sensitive actions ALWAYS require explicit approval by a user holding `verify.decide`
 * or `org.manage` before execution is permitted.
 */

import { AiCoreError } from './errors';
import type { ActionProposalState, ActionSensitivity } from './types';

export const ACTION_PROPOSAL_STATES: ReadonlyArray<ActionProposalState> = [
  'draft',
  'pending_approval',
  'approved',
  'rejected',
  'executing',
  'completed',
  'failed',
];

export type ActionTransitionCommand =
  | 'submit_for_approval'
  | 'approve'
  | 'reject'
  | 'execute'
  | 'retry';

const ALLOWED_STATE_TRANSITIONS: Record<ActionProposalState, ReadonlyArray<ActionProposalState>> = {
  draft: ['pending_approval', 'approved', 'rejected'],
  pending_approval: ['approved', 'rejected'],
  approved: ['executing', 'rejected'],
  rejected: [],
  executing: ['completed', 'failed'],
  completed: [],
  failed: ['pending_approval'],
};

export function canTransitionActionState(
  from: ActionProposalState,
  to: ActionProposalState,
): boolean {
  return ALLOWED_STATE_TRANSITIONS[from].includes(to);
}

export function determineInitialActionState(params: {
  sensitivity: ActionSensitivity;
  requiresApproval: boolean;
}): ActionProposalState {
  // Sensitive actions enter pending_approval immediately so they surface in governance queues;
  // standard actions start in draft so the user can review before confirming/executing.
  return params.sensitivity === 'sensitive' || params.requiresApproval
    ? 'pending_approval'
    : 'draft';
}

export function authorizeActionTransition(params: {
  currentState: ActionProposalState;
  command: ActionTransitionCommand;
  sensitivity: ActionSensitivity;
  requiresApproval: boolean;
  requiredPermission: string;
  actorPermissions: ReadonlyArray<string>;
  actorIsProposer: boolean;
}): { nextState: ActionProposalState; shouldExecuteTool: boolean } {
  const {
    currentState,
    command,
    sensitivity,
    requiresApproval,
    requiredPermission,
    actorPermissions,
    actorIsProposer,
  } = params;

  const isSensitive = sensitivity === 'sensitive' || requiresApproval;
  const canApproveSensitive =
    actorPermissions.includes('verify.decide') || actorPermissions.includes('org.manage');
  const hasToolPermission = actorPermissions.includes(requiredPermission);

  switch (command) {
    case 'submit_for_approval': {
      if (!canTransitionActionState(currentState, 'pending_approval')) {
        throw new AiCoreError({
          code: 'INVALID_STATE_TRANSITION',
          message: `Cannot submit action for approval from state "${currentState}".`,
        });
      }
      if (!actorIsProposer && !canApproveSensitive) {
        throw new AiCoreError({
          code: 'ACTION_FORBIDDEN',
          message: 'Only the proposer or an authorized reviewer can submit this action for approval.',
        });
      }
      return { nextState: 'pending_approval', shouldExecuteTool: false };
    }

    case 'approve': {
      if (!canTransitionActionState(currentState, 'approved')) {
        throw new AiCoreError({
          code: 'INVALID_STATE_TRANSITION',
          message: `Cannot approve action from state "${currentState}".`,
        });
      }
      if (isSensitive && !canApproveSensitive) {
        throw new AiCoreError({
          code: 'ACTION_FORBIDDEN',
          message: 'Approving sensitive AI actions requires the verify.decide or org.manage permission.',
        });
      }
      if (!isSensitive && !actorIsProposer && !canApproveSensitive) {
        throw new AiCoreError({
          code: 'ACTION_FORBIDDEN',
          message: 'You are not authorized to approve this action proposal.',
        });
      }
      return { nextState: 'approved', shouldExecuteTool: false };
    }

    case 'reject': {
      if (!canTransitionActionState(currentState, 'rejected')) {
        throw new AiCoreError({
          code: 'INVALID_STATE_TRANSITION',
          message: `Cannot reject action from state "${currentState}".`,
        });
      }
      if (!actorIsProposer && !canApproveSensitive) {
        throw new AiCoreError({
          code: 'ACTION_FORBIDDEN',
          message: 'You are not authorized to reject this action proposal.',
        });
      }
      return { nextState: 'rejected', shouldExecuteTool: false };
    }

    case 'execute': {
      if (!hasToolPermission) {
        throw new AiCoreError({
          code: 'ACTION_FORBIDDEN',
          message: `Missing required permission "${requiredPermission}" to execute this action.`,
        });
      }
      // Sensitive actions MUST be explicitly approved before execution
      if (currentState !== 'approved') {
        throw new AiCoreError({
          code: 'INVALID_STATE_TRANSITION',
          message: isSensitive
            ? `Sensitive actions require explicit approval before execution (current state: "${currentState}").`
            : `Action must be approved before execution (current state: "${currentState}").`,
        });
      }
      return { nextState: 'executing', shouldExecuteTool: true };
    }

    case 'retry': {
      if (currentState !== 'failed') {
        throw new AiCoreError({
          code: 'INVALID_STATE_TRANSITION',
          message: `Only failed actions can be queued for retry (current state: "${currentState}").`,
        });
      }
      if (!actorIsProposer && !canApproveSensitive) {
        throw new AiCoreError({
          code: 'ACTION_FORBIDDEN',
          message: 'You are not authorized to retry this failed action.',
        });
      }
      return { nextState: 'pending_approval', shouldExecuteTool: false };
    }
  }
}
