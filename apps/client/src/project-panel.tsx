import { useEffect, useState } from 'react';
import {
  AGENT_MODELS,
  BRIEF_FILE_DEFAULT,
  BRIEF_REQUIRED_FIELDS,
  BriefFilePathSchema,
  type BriefFileStatus,
  BriefFieldIdSchema,
  PLAN_SECTIONS,
  PlanSectionIdSchema,
  TOOL_POLICIES,
  agentModel,
  MethodSectionIdSchema,
  type BriefFieldId,
  type MethodDefinition,
  type MethodSectionId,
  type MessageContext,
  type ProjectEvent,
  type ProjectResponse,
} from '@harness/contracts';
import {
  applyMethod,
  editPlanSection,
  listMethods,
  overrideMethod,
  readEvents,
  readProject,
  resetMethod,
  updateBriefField,
  readBriefFile,
  writeBriefFile,
} from './api';
import { ArtifactsView } from './artifacts';
import {
  buildChanges,
  type ChangeEntry,
  type ChangeKind,
  type ChangeWho,
} from './project-changes';
import { DocumentSection } from './document-section';
import { PlanCheckInCard } from './plan-check-in-view';
import {
  documentChanges,
  editorLabel,
  type DocumentChange,
} from './project-notes';
export type DetailItem =
  'brief' | 'method' | 'plan' | 'agents' | 'artifacts' | 'history';
import { workLabels } from './live';

// The left panel for a persisted project: switch projects, start a new one,
// and open the Brief, Method, Plans, Agents, or History beside the panes.
// Everything shown here is the service's projection; edits go through
// commands and the returned project replaces the current one.

const fieldLabels: Record<BriefFieldId, string> = {
  goal: 'Goal',
  scope: 'Scope',
  constraints: 'Constraints',
  doneMeans: 'Done means',
  checks: 'Checks',
  audience: 'Audience',
};

const fieldStateLabels = {
  missing: 'Not yet decided',
  inferred: 'Inferred — confirm?',
  confirmed: 'Confirmed',
  skipped: 'Skipped',
  corrected: 'Corrected',
} as const;

const sectionLabels: Record<MethodSectionId, string> = {
  hardRules: 'Hard rules',
  preferences: 'Preferences',
  promptGuidance: 'Prompt guidance',
  skills: 'Skills',
  outputExpectations: 'Output expectations',
  checks: 'Checks',
  scopeRestrictions: 'Scope restrictions',
};
const sectionHints: Record<MethodSectionId, string> = {
  hardRules: 'Things agents must never do or always do.',
  preferences: 'How to lean when there is a choice.',
  promptGuidance: 'Extra instruction every agent gets.',
  skills: 'Named skills agents should apply.',
  outputExpectations: 'What a finished task hands back.',
  checks: 'Commands that must pass before done.',
  scopeRestrictions: 'Where agents may and may not write.',
};
// The coordinator phrase that edits each Method section.
const sectionExamples: Record<MethodSectionId, string> = {
  hardRules: 'Hard rules',
  preferences: 'Preferences',
  promptGuidance: 'Guidance',
  skills: 'Skills',
  outputExpectations: 'Outputs',
  checks: 'Checks',
  scopeRestrictions: 'Scope restrictions',
};

// ---------------------------------------------------------------------------

function BriefView({ project, busy, onProject, onError }: DetailProps) {
  const [editing, setEditing] = useState<BriefFieldId>();
  const [draft, setDraft] = useState('');
  const brief = project.projection.brief;
  const projectId = project.projection.projectId;
  const run = async (
    fieldId: BriefFieldId,
    action: 'confirm' | 'correct' | 'skip',
    value?: string,
  ) => {
    try {
      const result = await updateBriefField(
        projectId,
        brief.lastSequence,
        fieldId,
        action,
        value,
      );
      onProject(result.project);
      setEditing(undefined);
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : 'The Overview was not updated.',
      );
    }
  };
  return (
    <div className="brief-view">
      <p className="detail-lead">
        {project.summary.briefReady
          ? 'Required fields are decided. Agents read this before they start.'
          : 'Answer the planner, or fill in fields here. Goal, scope, and done means are required.'}
      </p>
      <ul className="field-list">
        {BriefFieldIdSchema.options.map((fieldId) => {
          const field = brief.fields[fieldId];
          const required = BRIEF_REQUIRED_FIELDS.includes(fieldId);
          return (
            <li key={fieldId} className={`field-row state-${field.state}`}>
              <div className="field-head">
                <strong>{fieldLabels[fieldId]}</strong>
                <span className="field-state">
                  {fieldStateLabels[field.state]}
                  {required && field.state === 'missing' ? ' · required' : ''}
                </span>
              </div>
              {editing === fieldId ? (
                <form
                  className="field-edit"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (draft.trim())
                      void run(fieldId, 'correct', draft.trim());
                  }}
                >
                  <textarea
                    autoFocus
                    rows={2}
                    value={draft}
                    aria-label={`${fieldLabels[fieldId]} value`}
                    onChange={(event) => setDraft(event.target.value)}
                  />
                  <div className="ask-actions">
                    <button
                      type="submit"
                      className="primary-action small"
                      disabled={busy}
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      className="secondary-action small"
                      onClick={() => setEditing(undefined)}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  {field.value ? (
                    <p className="field-value">{field.value}</p>
                  ) : null}
                  <div className="ask-actions">
                    {field.state === 'inferred' ? (
                      <button
                        type="button"
                        className="primary-action small"
                        disabled={busy}
                        onClick={() => void run(fieldId, 'confirm')}
                      >
                        Confirm
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="secondary-action small"
                      disabled={busy}
                      onClick={() => {
                        setDraft(field.value ?? '');
                        setEditing(fieldId);
                      }}
                    >
                      {field.value ? 'Edit' : 'Write'}
                    </button>
                    {field.state === 'missing' || field.state === 'inferred' ? (
                      <button
                        type="button"
                        className="quiet-button"
                        disabled={busy}
                        onClick={() => void run(fieldId, 'skip')}
                      >
                        Skip
                      </button>
                    ) : null}
                  </div>
                </>
              )}
            </li>
          );
        })}
      </ul>
      {brief.requests.length ? (
        <section className="brief-requests">
          <h3>Requests</h3>
          <ul>
            {brief.requests.map((request) => (
              <li key={request.id}>
                <span className="field-state">{request.category}</span>{' '}
                {request.text}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <SaveOverview project={project} onProject={onProject} onError={onError} />
      <p className="detail-foot">
        Overview v{brief.version} ·{' '}
        <code>{project.brief.digest.slice(0, 19)}…</code>
      </p>
    </div>
  );
}

// Saving the Overview as a Markdown file in the folder: you see the exact
// text and where it goes, whether a file is already there, and nothing is
// written until you press the button. Replacing a file takes a second,
// explicit choice.
function SaveOverview({
  project,
  onProject,
  onError,
}: Pick<DetailProps, 'project' | 'onProject' | 'onError'>) {
  const projectId = project.projection.projectId;
  const saved = project.projection.brief.file;
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState(saved?.path ?? BRIEF_FILE_DEFAULT);
  const [status, setStatus] = useState<BriefFileStatus>();
  const [problem, setProblem] = useState<string>();
  const [replace, setReplace] = useState(false);
  const [saving, setSaving] = useState(false);
  const digest = project.brief.digest;
  const valid = BriefFilePathSchema.safeParse(path);

  useEffect(() => {
    if (!open || !valid.success) return;
    let active = true;
    const timer = setTimeout(() => {
      readBriefFile(projectId, valid.data)
        .then((next) => {
          if (!active) return;
          setStatus(next);
          setProblem(undefined);
          setReplace(false);
        })
        .catch((error: unknown) => {
          if (!active) return;
          setStatus(undefined);
          setProblem(
            error instanceof Error
              ? error.message
              : 'That path cannot be used.',
          );
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
    // The Overview's digest changing means the file may now match or not.
  }, [open, projectId, valid.success, valid.data, digest]);

  if (!project.projection.project.repository) {
    return (
      <section className="brief-save">
        <h3>Save as a file</h3>
        <p className="muted">
          Attach a folder to save the Overview into it as Markdown.
        </p>
      </section>
    );
  }
  const upToDate = saved?.digest === digest;
  const save = async () => {
    if (!status || !valid.success) return;
    setSaving(true);
    try {
      const result = await writeBriefFile(projectId, {
        expectedSequence: project.projection.brief.lastSequence,
        path: valid.data,
        digest,
        ...(status.exists && replace && status.digest
          ? { replaceDigest: status.digest }
          : {}),
      });
      onProject(result.project);
      setOpen(false);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'It was not saved.');
      // Whatever changed, show the folder as it is now.
      setStatus(
        await readBriefFile(projectId, valid.data).catch(() => undefined),
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="brief-save">
      <h3>Save as a file</h3>
      {saved ? (
        <p className="muted">
          Saved to <code>{saved.path}</code>
          {upToDate ? ', up to date.' : '. The Overview has changed since.'}
        </p>
      ) : null}
      {!open ? (
        <button
          type="button"
          className="secondary-action small"
          onClick={() => setOpen(true)}
        >
          {saved ? 'Save again…' : 'Preview and save…'}
        </button>
      ) : (
        <div className="brief-save-form">
          <label>
            <span>File in {project.projection.project.repository.name}</span>
            <input
              value={path}
              spellCheck={false}
              onChange={(event) => setPath(event.target.value)}
              aria-invalid={!valid.success}
            />
          </label>
          {!valid.success ? (
            <p className="brief-save-note is-problem">
              {valid.error.issues[0]?.message ??
                'Use a relative path ending in .md.'}
            </p>
          ) : problem ? (
            <p className="brief-save-note is-problem">{problem}</p>
          ) : status === undefined ? (
            <p className="brief-save-note">Checking the folder…</p>
          ) : status.same ? (
            <p className="brief-save-note">
              {status.path} already holds exactly this Overview.
            </p>
          ) : status.exists ? (
            <label className="brief-save-note is-warning">
              <input
                type="checkbox"
                checked={replace}
                onChange={(event) => setReplace(event.target.checked)}
              />{' '}
              {status.path} already exists. Replace it with the text below.
            </label>
          ) : (
            <p className="brief-save-note">A new file: {status.path}</p>
          )}
          <pre
            className="brief-save-preview"
            aria-label="Exactly what is written"
          >
            {project.brief.markdown}
          </pre>
          <div className="brief-save-actions">
            <button
              type="button"
              className="primary-action small"
              disabled={
                saving ||
                !status ||
                status.same ||
                Boolean(problem) ||
                (status.exists && !replace)
              }
              onClick={() => void save()}
            >
              {status?.exists
                ? `Replace ${status.path}`
                : `Write ${valid.success ? valid.data : 'file'}`}
            </button>
            <button
              type="button"
              className="secondary-action small"
              onClick={() => setOpen(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function MethodView({
  project,
  busy,
  onProject,
  onError,
  onAsk,
}: DetailProps & { onAsk?: ((context: MessageContext) => void) | undefined }) {
  const [catalog, setCatalog] = useState<MethodDefinition[]>();
  const method = project.projection.method;
  const projectId = project.projection.projectId;
  useEffect(() => {
    let active = true;
    void listMethods()
      .then((methods) => {
        if (active) setCatalog(methods);
      })
      .catch(() => {
        if (active) setCatalog([]);
      });
    return () => {
      active = false;
    };
  }, []);
  const resolved = (sectionId: MethodSectionId): string[] => {
    if (!method) return [];
    const override = [...method.overrides]
      .reverse()
      .find((entry) => entry.sectionId === sectionId);
    return override ? override.value : method.definition[sectionId];
  };
  const pinned = Object.values(project.projection.methodSnapshots).length;
  const apply = async (definition: MethodDefinition) => {
    try {
      const result = await applyMethod(
        projectId,
        method?.lastSequence ?? project.projection.lastSequence,
        { catalogId: definition.id, catalogVersion: definition.version },
      );
      onProject(result.project);
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : 'The Playbook was not applied.',
      );
    }
  };
  const save = async (sectionId: MethodSectionId, value: string[]) => {
    if (!method) return;
    try {
      const result = await overrideMethod(
        projectId,
        method.lastSequence,
        sectionId,
        value,
      );
      onProject(result.project);
    } catch (error) {
      onError(
        error instanceof Error ? error.message : 'The override was not saved.',
      );
      throw error;
    }
  };
  return (
    <div className="method-view">
      {method ? (
        <>
          <p className="detail-lead">
            <strong>{method.definition.title}</strong> v
            {method.definition.version} · project version {method.version} ·
            pinned to {pinned} {pinned === 1 ? 'task' : 'tasks'}
          </p>
          <p className="field-value">{method.definition.purpose}</p>
          <p className="field-state">
            When to use: {method.definition.whenToUse}
          </p>
          <p className="field-state">
            Tools:{' '}
            {
              TOOL_POLICIES[method.definition.agentDefaults?.tools ?? 'full']
                .label
            }{' '}
            ·{' '}
            {
              TOOL_POLICIES[method.definition.agentDefaults?.tools ?? 'full']
                .note
            }
          </p>
          <DocumentChanges project={project} document="method" />
          <div className="doc">
            {MethodSectionIdSchema.options.map((sectionId) => {
              const override = [...method.overrides]
                .reverse()
                .find((o) => o.sectionId === sectionId);
              const example = `${sectionExamples[sectionId]}: …`;
              return (
                <DocumentSection
                  key={sectionId}
                  id={`method-${sectionId}`}
                  title={sectionLabels[sectionId]}
                  hint={sectionHints[sectionId]}
                  lines={resolved(sectionId)}
                  meta={
                    override
                      ? `${editorLabel(override.source)} · #${override.recordedAtSequence}`
                      : 'from catalog'
                  }
                  example={example}
                  busy={busy}
                  onSave={(lines) => save(sectionId, lines)}
                  {...(onAsk
                    ? {
                        onAsk: (line: string, index: number) =>
                          onAsk({
                            kind: 'method',
                            label: `Playbook · ${sectionLabels[sectionId]}`,
                            detail: line,
                            sectionId,
                            line: index + 1,
                          }),
                      }
                    : {})}
                />
              );
            })}
          </div>
          <p className="detail-foot">
            Customizing changes future tasks only; tasks already assigned keep
            the Method they started with.
          </p>
          {method.overrides.length ? (
            <div className="ask-actions">
              <button
                type="button"
                className="secondary-action small"
                disabled={busy}
                onClick={() => {
                  void resetMethod(projectId, method.lastSequence)
                    .then((result) => onProject(result.project))
                    .catch((error: unknown) =>
                      onError(
                        error instanceof Error
                          ? error.message
                          : 'The Playbook was not reset.',
                      ),
                    );
                }}
              >
                Reset to catalog
              </button>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <p className="detail-lead">
            <strong>Default behavior.</strong> Agents work the way the model
            does, with no extra rules, skills, or checks. Apply a Method if you
            want to shape how they work in this project.
          </p>
          {!catalog ? (
            <p className="field-state">Loading the catalog…</p>
          ) : null}
          <ul className="field-list">
            {(catalog ?? []).map((definition) => (
              <li key={definition.id} className="field-row">
                <div className="field-head">
                  <strong>{definition.title}</strong>
                  <span className="field-state">v{definition.version}</span>
                </div>
                <p className="field-value">{definition.purpose}</p>
                <p className="field-state">
                  When to use: {definition.whenToUse}
                </p>
                <p className="field-state">
                  Tools:{' '}
                  {
                    TOOL_POLICIES[definition.agentDefaults?.tools ?? 'full']
                      .label
                  }
                  {definition.agentDefaults?.modelTier
                    ? ` · ${definition.agentDefaults.modelTier} model`
                    : ''}
                </p>
                <div className="ask-actions">
                  <button
                    type="button"
                    className="primary-action small"
                    disabled={busy}
                    onClick={() => void apply(definition)}
                  >
                    Apply
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function PlanView({
  project,
  busy,
  onProject,
  onError,
  onAsk,
}: DetailProps & { onAsk?: ((context: MessageContext) => void) | undefined }) {
  const projectId = project.projection.projectId;
  const doc = project.projection.planDocument;
  const plans = Object.values(project.projection.plans).sort(
    (a, b) => b.version - a.version,
  );
  const save = async (
    sectionId: (typeof PlanSectionIdSchema.options)[number],
    lines: string[],
  ) => {
    try {
      const result = await editPlanSection(
        projectId,
        doc.lastSequence,
        sectionId,
        lines,
      );
      onProject(result.project);
      return result.project;
    } catch (error) {
      onError(
        error instanceof Error ? error.message : 'The section was not saved.',
      );
      throw error;
    }
  };
  // The second half of a move: the document moved, so read its sequence
  // from the response the first half returned.
  const saveInto = async (
    sectionId: (typeof PlanSectionIdSchema.options)[number],
    lines: string[],
  ) => {
    const current = await readProject(projectId);
    const result = await editPlanSection(
      projectId,
      current.projection.planDocument.lastSequence,
      sectionId,
      lines,
    );
    onProject(result.project);
  };
  return (
    <div className="plan-view">
      <p className="detail-lead">
        What the project should become, in your words. Edit any section, or tell
        the coordinator (“Features: offline sync”). Tasks below are the work
        derived from it.
      </p>
      <PlanCheckInCard
        project={project}
        onProject={onProject}
        onError={onError}
      />
      <DocumentChanges project={project} document="plan" />
      <div className="doc">
        {PlanSectionIdSchema.options.map((sectionId) => {
          const section = doc.sections[sectionId];
          return (
            <DocumentSection
              key={sectionId}
              id={`plan-${sectionId}`}
              title={PLAN_SECTIONS[sectionId].title}
              hint={PLAN_SECTIONS[sectionId].hint}
              lines={section?.lines ?? []}
              meta={
                section
                  ? `${editorLabel(section.source)} · #${section.updatedAtSequence}`
                  : 'empty'
              }
              example={`${PLAN_SECTIONS[sectionId].title}: …`}
              busy={busy}
              onSave={async (lines) => {
                await save(sectionId, lines);
              }}
              {...(onAsk
                ? {
                    onAsk: (line: string, index: number) =>
                      onAsk({
                        kind: 'plan',
                        label: `Plan · ${PLAN_SECTIONS[sectionId].title}`,
                        detail: line,
                        sectionId,
                        line: index + 1,
                      }),
                  }
                : {})}
              onMove={(line, index, targetId) => {
                const to = PlanSectionIdSchema.parse(targetId);
                const fromLines = (section?.lines ?? []).filter(
                  (_, at) => at !== index,
                );
                const toLines = [...(doc.sections[to]?.lines ?? []), line];
                void save(sectionId, fromLines)
                  .then(() => saveInto(to, toLines))
                  .catch(() => undefined);
              }}
              moveTargets={PlanSectionIdSchema.options
                .filter((id) => id !== sectionId)
                .map((id) => ({ id, title: PLAN_SECTIONS[id].title }))}
              footer={<SectionTasks project={project} sectionId={sectionId} />}
            />
          );
        })}
      </div>
      <h3 className="doc-tasks-title">Tasks</h3>
      {!plans.length ? (
        <p className="field-value muted">
          No tasks yet. Tell the planner what to build and it will propose them.
        </p>
      ) : null}
      {plans.map((plan) => {
        const status = plan.supersededByPlanId
          ? 'superseded'
          : plan.assignedAtSequence
            ? 'assigned'
            : 'proposed';
        return (
          <section key={plan.id} className={`plan-block plan-${status}`}>
            <div className="field-head">
              <strong>Tasks v{plan.version}</strong>
              <span className="field-state">{status}</span>
            </div>
            <p className="field-value">{plan.request}</p>
            <ol className="plan-tasks">
              {plan.tasks.map((row, index) => {
                const task = Object.values(project.projection.tasks).find(
                  (candidate) =>
                    candidate.planId === plan.id &&
                    candidate.planTaskIndex === index,
                );
                return (
                  <li key={index} className={`category-${row.category}`}>
                    <span className="cat-dot" aria-hidden="true" />
                    <span className="plan-task-index">{index + 1}</span>
                    <span className="plan-task-title">
                      {row.title}
                      {task ? ` · ${workLabels[task.state]}` : ''}
                    </span>
                    <span className="plan-task-agent">
                      {row.agentName}
                      {row.dependsOn.length
                        ? ` · after ${row.dependsOn.map((d) => d + 1).join(', ')}`
                        : ''}
                      {row.requiredChecks.length
                        ? ` · checks: ${row.requiredChecks.join(', ')}`
                        : ''}
                      {row.modelTier ? ` · ${row.modelTier} model` : ''}
                      {row.sections?.length ? (
                        <>
                          {' · '}
                          {row.sections.map((id) => (
                            <a
                              key={id}
                              className="section-chip"
                              href={`#doc-plan-${id}`}
                            >
                              {PLAN_SECTIONS[id].title}
                            </a>
                          ))}
                        </>
                      ) : null}
                      <br />
                      {row.whySeparate} {row.whyThisAgent}
                    </span>
                  </li>
                );
              })}
            </ol>
            <p className="plan-why">{plan.whyThisMany}</p>
          </section>
        );
      })}
    </div>
  );
}

// Tasks that implement a Plan section, with their state.
function SectionTasks({
  project,
  sectionId,
}: {
  project: ProjectResponse;
  sectionId: (typeof PlanSectionIdSchema.options)[number];
}) {
  const tasks = Object.values(project.projection.tasks)
    .filter((task) => task.sections?.includes(sectionId))
    .sort((a, b) => a.createdAtSequence - b.createdAtSequence);
  if (!tasks.length) return null;
  return (
    <p className="doc-section-tasks">
      {tasks.map((task, index) => {
        const agent = project.projection.agents[task.agentId];
        return (
          <span key={task.id} className={`doc-task task-${task.state}`}>
            {index > 0 ? ' · ' : ''}
            <span className={`cat-dot work-${task.state}`} aria-hidden="true" />
            {task.title.length > 48
              ? `${task.title.slice(0, 47)}…`
              : task.title}
            {agent ? ` — ${agent.name}` : ''} · {workLabels[task.state]}
          </span>
        );
      })}
    </p>
  );
}

// The last few edits to a document, with what each one added and removed.
function DocumentChanges({
  project,
  document,
}: {
  project: ProjectResponse;
  document: 'plan' | 'method';
}) {
  const [changes, setChanges] = useState<DocumentChange[]>();
  const [open, setOpen] = useState<number>();
  const projectId = project.projection.projectId;
  const lastSequence = project.projection.lastSequence;
  useEffect(() => {
    let active = true;
    void readEvents(projectId)
      .then((page) => {
        if (!active) return;
        const planTitles = Object.fromEntries(
          PlanSectionIdSchema.options.map((id) => [
            id,
            PLAN_SECTIONS[id].title,
          ]),
        );
        setChanges(
          documentChanges(page.events, {
            plan: planTitles,
            method: sectionLabels,
          }).filter((change) => change.document === document),
        );
      })
      .catch(() => {
        if (active) setChanges([]);
      });
    return () => {
      active = false;
    };
  }, [projectId, lastSequence, document]);
  if (!changes?.length) return null;
  return (
    <ol className="doc-changes" aria-label="Recent changes">
      {changes.slice(0, 5).map((change) => (
        <li key={change.sequence}>
          <button
            type="button"
            className="doc-change"
            aria-expanded={open === change.sequence}
            onClick={() =>
              setOpen(open === change.sequence ? undefined : change.sequence)
            }
          >
            <span className="doc-change-section">{change.section}</span>
            <span className="doc-change-who">{editorLabel(change.source)}</span>
            <span className="doc-change-delta">
              {change.added.length ? `+${change.added.length}` : ''}
              {change.added.length && change.removed.length ? ' ' : ''}
              {change.removed.length ? `−${change.removed.length}` : ''}
              {!change.added.length && !change.removed.length
                ? 'reordered'
                : ''}
            </span>
          </button>
          {open === change.sequence ? (
            <ul className="doc-change-lines">
              {change.added.map((line) => (
                <li key={`+${line}`} className="added">
                  {line}
                </li>
              ))}
              {change.removed.map((line) => (
                <li key={`-${line}`} className="removed">
                  {line}
                </li>
              ))}
            </ul>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

function AgentsView({ project }: DetailProps) {
  const agents = Object.values(project.projection.agents).sort(
    (a, b) => a.createdAtSequence - b.createdAtSequence,
  );
  if (!agents.length) {
    return (
      <p className="detail-lead">
        No agents yet. Assign a plan, or open one from the header to start work
        directly.
      </p>
    );
  }
  return (
    <ul className="field-list">
      {agents.map((agent) => {
        const task = agent.currentTaskId
          ? project.projection.tasks[agent.currentTaskId]
          : undefined;
        const snapshot = task?.methodSnapshotId
          ? project.projection.methodSnapshots[task.methodSnapshotId]
          : undefined;
        return (
          <li key={agent.id} className={`field-row category-${agent.category}`}>
            <div className="field-head">
              <span className="cat-dot" aria-hidden="true" />
              <strong>{agent.name}</strong>
              <span className={`pane-state work-${agent.work}`}>
                {workLabels[agent.work]}
              </span>
            </div>
            <p className="field-value">
              {task ? task.title : 'Nothing in progress.'}
            </p>
            <p className="field-state">
              {agent.taskIds.length}{' '}
              {agent.taskIds.length === 1 ? 'task' : 'tasks'} so far
              {` · ${AGENT_MODELS[agentModel(agent)].label}`}
              {task?.skills.length
                ? ` · skills: ${task.skills.join(', ')}`
                : ''}
              {task?.modelTier ? ` · ${task.modelTier} model` : ''}
              {snapshot
                ? ` · Playbook ${snapshot.resolved.title} (pinned v${snapshot.methodVersion})`
                : task
                  ? ' · default behavior'
                  : ''}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

function HistoryView({
  project,
  onAsk,
  onOpenArtifact,
  onOpenAgent,
  onOpenSection,
}: DetailProps & {
  onAsk?: ((context: MessageContext) => void) | undefined;
  onOpenArtifact?: ((path: string) => void) | undefined;
  onOpenAgent?: ((agentId: string) => void) | undefined;
  onOpenSection?: ((item: DetailItem) => void) | undefined;
}) {
  const [events, setEvents] = useState<ProjectEvent[]>();
  const [who, setWho] = useState<'all' | ChangeWho>('all');
  const [kind, setKind] = useState<'all' | ChangeKind>('all');
  const [raw, setRaw] = useState(false);
  const [open, setOpen] = useState<string>();
  const projectId = project.projection.projectId;
  const lastSequence = project.projection.lastSequence;

  useEffect(() => {
    let active = true;
    void readEvents(projectId)
      .then((page) => {
        if (active) setEvents(page.events);
      })
      .catch(() => {
        if (active) setEvents([]);
      });
    return () => {
      active = false;
    };
  }, [projectId, lastSequence]);

  if (!events) return <p className="field-state">Loading changes…</p>;

  if (raw) {
    return (
      <>
        <div className="changes-filters">
          <button
            type="button"
            className="quiet-button is-on"
            onClick={() => setRaw(false)}
          >
            Changes
          </button>
          <span className="doc-hint">Raw events</span>
        </div>
        <ol className="history-list">
          {[...events].reverse().map((event) => (
            <li key={event.id}>
              <span className="history-seq">{event.sequence}</span>
              <code>{event.type}</code>
              <span className="field-state">
                {event.source}
                {event.adapter ? ` · ${event.adapter.id}` : ''}
              </span>
            </li>
          ))}
        </ol>
      </>
    );
  }

  const changes = buildChanges(events).filter(
    (change) =>
      (who === 'all' || change.who === who) &&
      (kind === 'all' || change.kind === kind),
  );

  const openTarget = (change: ChangeEntry) => {
    const target = change.target;
    if (!target) return;
    if (target.kind === 'file') onOpenArtifact?.(target.path);
    if (target.kind === 'agent') onOpenAgent?.(target.agentId);
    if (target.kind === 'plan') onOpenSection?.('plan');
    if (target.kind === 'method') onOpenSection?.('method');
  };

  return (
    <>
      <div className="changes-filters">
        <select
          value={who}
          aria-label="Filter by who changed it"
          onChange={(event) => setWho(event.target.value as 'all' | ChangeWho)}
        >
          <option value="all">Everyone</option>
          <option value="you">You</option>
          <option value="coordinator">Planner</option>
          <option value="agent">Agents</option>
          <option value="harness">Harness</option>
        </select>
        <select
          value={kind}
          aria-label="Filter by what changed"
          onChange={(event) =>
            setKind(event.target.value as 'all' | ChangeKind)
          }
        >
          <option value="all">Everything</option>
          <option value="idea">Ideas</option>
          <option value="file">Files</option>
          <option value="check">Checks</option>
          <option value="task">Tasks</option>
          <option value="decision">Decisions</option>
          <option value="setting">Settings</option>
        </select>
        <button
          type="button"
          className="quiet-button"
          onClick={() => setRaw(true)}
        >
          Raw events
        </button>
      </div>
      {changes.length === 0 ? (
        <p className="field-value muted">Nothing matches that filter.</p>
      ) : null}
      <ol className="changes-list">
        {changes.map((change) => (
          <li key={change.id} className={`change change-${change.kind}`}>
            <div className="change-head">
              <span
                className={`change-dot who-${change.who}`}
                aria-hidden="true"
              />
              {change.target ? (
                <button
                  type="button"
                  className="change-title"
                  onClick={() => openTarget(change)}
                >
                  {change.title}
                </button>
              ) : (
                <span className="change-title">{change.title}</span>
              )}
              <span className="change-who">{change.who}</span>
            </div>
            {change.added?.length || change.removed?.length ? (
              <button
                type="button"
                className="change-delta"
                aria-expanded={open === change.id}
                onClick={() =>
                  setOpen(open === change.id ? undefined : change.id)
                }
              >
                {change.added?.length ? `+${change.added.length}` : ''}
                {change.added?.length && change.removed?.length ? ' ' : ''}
                {change.removed?.length ? `−${change.removed.length}` : ''}
              </button>
            ) : null}
            {open === change.id ? (
              <ul className="change-lines">
                {change.added?.map((line) => (
                  <li key={`+${line}`} className="added">
                    {line}
                  </li>
                ))}
                {change.removed?.map((line) => (
                  <li key={`-${line}`} className="removed">
                    {line}
                  </li>
                ))}
              </ul>
            ) : null}
            {change.detail ? (
              <p className="change-detail">{change.detail}</p>
            ) : null}
            {onAsk && change.target?.kind === 'file' ? (
              <button
                type="button"
                className="quiet-button change-ask"
                onClick={() =>
                  onAsk({
                    kind: 'file',
                    label: change.title,
                    ...(change.detail ? { detail: change.detail } : {}),
                    path: change.title,
                  })
                }
              >
                Ask about this
              </button>
            ) : null}
          </li>
        ))}
      </ol>
    </>
  );
}

interface DetailProps {
  project: ProjectResponse;
  busy: boolean;
  onProject: (next: ProjectResponse) => void;
  onError: (message: string) => void;
}

export function ProjectDetail({
  item,
  artifact,
  onSelectArtifact,
  onAsk,
  onOpenArtifact,
  onOpenAgent,
  onOpenSection,
  onClose,
  ...props
}: DetailProps & {
  item: DetailItem;
  onAsk?: ((context: MessageContext) => void) | undefined;
  onOpenArtifact?: ((path: string) => void) | undefined;
  onOpenAgent?: ((agentId: string) => void) | undefined;
  onOpenSection?: ((item: DetailItem) => void) | undefined;
  artifact?: string | undefined;
  onSelectArtifact?: ((path: string | undefined) => void) | undefined;
  onClose: () => void;
}) {
  const titles: Record<DetailItem, string> = {
    brief: 'Overview',
    method: 'Playbook',
    plan: 'Plan',
    agents: 'Agents',
    artifacts: 'Files',
    history: 'History',
  };
  return (
    <aside
      className={`detail detail-${item}`}
      role="complementary"
      aria-label={titles[item]}
    >
      <header className="detail-header">
        <strong>{titles[item]}</strong>
        <button
          type="button"
          className="pane-close"
          aria-label={`Close ${titles[item]}`}
          onClick={onClose}
        >
          ×
        </button>
      </header>
      <div className="detail-body">
        {item === 'brief' ? <BriefView {...props} /> : null}
        {item === 'method' ? <MethodView {...props} onAsk={onAsk} /> : null}
        {item === 'plan' ? <PlanView {...props} onAsk={onAsk} /> : null}
        {item === 'agents' ? <AgentsView {...props} /> : null}
        {item === 'artifacts' ? (
          <ArtifactsView
            project={props.project}
            selected={artifact}
            onSelect={onSelectArtifact ?? (() => undefined)}
            onAsk={onAsk}
          />
        ) : null}
        {item === 'history' ? (
          <HistoryView
            {...props}
            onAsk={onAsk}
            onOpenArtifact={onOpenArtifact}
            onOpenAgent={onOpenAgent}
            onOpenSection={onOpenSection}
          />
        ) : null}
      </div>
    </aside>
  );
}
