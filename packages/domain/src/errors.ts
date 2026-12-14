// Why an event could not be applied to a project.
export class ProjectionError extends Error {
  constructor(
    readonly code:
      | 'sequence_gap'
      | 'sequence_collision'
      | 'missing_entity'
      | 'duplicate_entity'
      | 'state_mismatch'
      | 'completion_blocked'
      | 'missing_project'
      | 'project_mismatch'
      | 'invalid_payload'
      | 'thread_closed'
      | 'agent_busy'
      | 'ask_open'
      | 'inputs_missing'
      | 'not_approved'
      | 'plan_conflict'
      | 'plan_superseded'
      | 'plan_incomplete'
      | 'snapshot_mismatch',
    message: string,
  ) {
    super(message);
    this.name = 'ProjectionError';
  }
}

// A task, agent or other project entity asked to move to a state it
// cannot reach from where it is.
export class TransitionError extends Error {
  readonly code: 'invalid_transition' | 'terminal_state';

  constructor(
    readonly entity: string,
    readonly from: string,
    readonly to: string,
    code: 'invalid_transition' | 'terminal_state',
  ) {
    super(`Cannot transition ${entity} from ${from} to ${to}: ${code}.`);
    this.name = 'TransitionError';
    this.code = code;
  }
}
