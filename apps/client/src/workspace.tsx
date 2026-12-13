import {
  notificationsSupported,
  useAttentionSignals,
  useNotifyPreference,
  useProjectSync,
} from './project-sync';
import { useState } from 'react';
import { PlanChips } from './plan-meters';
import type { ProjectListResponse, ProjectResponse } from '@harness/contracts';
import {
  attachRepository,
  createAgent,
  editPlanSection,
  listProjects,
  setSpendLimit,
  setTrust,
  removeCommandRule,
} from './api';
import {
  PLAN_SECTIONS,
  TRUST_POLICIES,
  TrustPolicySchema,
  describeSpend,
  formatUsd,
  projectSpend,
  formatTokens,
  projectTrust,
  type MessageContext,
  type PlanSectionId,
} from '@harness/contracts';
import { FolderPicker } from './folder-picker';
import {
  firstPane,
  liveTargetId,
  liveTargets,
  workLabels,
  type LiveTarget,
} from './live';
import { LivePane } from './live-pane';
import {
  agentsNote,
  artifactsNote,
  briefNote,
  methodNote,
  planNote,
  runtimeLabel,
  runtimeNote,
  statusLabels,
} from './project-notes';
import { MapView } from './map-view';
import { ReviewView } from './review-view';
import { ProjectDetail, type DetailItem } from './project-panel';
import { PromptsView } from './prompts-view';
import { InboxView, type RepeatDraft } from './inbox-view';
import { unseenCount } from './inbox-model';
import { UsageView } from './usage-view';
import { RulesView } from './rules-view';
import { rulesNote } from './rules-model';
import { roomToFollow, stagePanel } from './stage-panel';

// The project screen, conversation first: the conversation fills the
// middle, as in Claude Code. Review, Plan, Map and the rest open one at a
// time in a panel on the right, next to it, never instead of it.

// Rooms shown side by side at most; the rest stay a tab away.
const MAX_PANES = 2;

// Panels that need more room than a column: Review's diffs, the Map.
const WIDE_PANELS: readonly Panel[] = ['review', 'map'];

type Panel =
  DetailItem | 'review' | 'map' | 'prompts' | 'inbox' | 'usage' | 'rules';

function targetName(target: LiveTarget): string {
  return target.kind === 'agent' ? target.agent.name : 'Planner';
}

function targetCategory(target: LiveTarget): string {
  return target.kind === 'agent' ? target.agent.category : 'neutral';
}

export function Workspace({
  initial,
  projects,
  onProjects,
  onHome,
  onError,
  onNotice,
}: {
  initial: ProjectResponse;
  projects: ProjectListResponse['projects'];
  onProjects: (projects: ProjectListResponse['projects']) => void;
  onHome: () => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const [project, setProject] = useState(initial);
  const [open, setOpen] = useState<string[]>(() => [firstPane(initial)]);
  const [active, setActive] = useState(0);
  const [sideOpen, setSideOpen] = useState(
    () => typeof window === 'undefined' || window.innerWidth > 960,
  );
  // The panel beside the conversation. Until you pick one yourself, it
  // follows the project's stage (Overview, Plan, Map, Review) in a window
  // wide enough to show it without folding the sidebar.
  const [detail, setDetail] = useState<Panel | undefined>(() =>
    roomToFollow() ? stagePanel(initial.summary.status) : undefined,
  );
  const [following, setFollowing] = useState(true);
  const [artifact, setArtifact] = useState<string>();
  // Review keeps its place while you go and ask about something.
  const [reviewOpened, setReviewOpened] = useState(detail === 'review');
  const [seenStatus, setSeenStatus] = useState(initial.summary.status);
  const status = project.summary.status;
  if (status !== seenStatus) {
    setSeenStatus(status);
    const next = stagePanel(status);
    if (next && next !== detail && following && roomToFollow()) {
      if (next === 'review') setReviewOpened(true);
      setDetail(next);
    }
  }
  const openPanel = (panel: Panel | undefined) => {
    // Your own choice stops the following until you close the panel.
    setFollowing(panel === undefined);
    if (panel === 'review') setReviewOpened(true);
    // In a narrower window the sidebar folds away so the conversation and
    // the panel both keep room; ☰ brings it back.
    if (panel && typeof window !== 'undefined' && window.innerWidth <= 1100) {
      setSideOpen(false);
    }
    setDetail(panel);
  };
  const togglePanel = (panel: Panel) =>
    openPanel(detail === panel ? undefined : panel);
  // What each conversation's next message points at. Documents and
  // artifacts attach here; the pane shows the chips and sends them.
  const [contexts, setContexts] = useState<
    Record<string, readonly MessageContext[]>
  >({});
  // Text put back into a room's message box from the Prompts list.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // A prompt to repeat, carried from the Prompts list to the inbox form.
  const [repeatDraft, setRepeatDraft] = useState<RepeatDraft>();
  const openArtifact = (path: string) => {
    setArtifact(path);
    openPanel('artifacts');
  };
  const [picking, setPicking] = useState(false);
  const repository = project.projection.project.repository;

  const attach = async (path: string) => {
    setPicking(false);
    try {
      const result = await attachRepository(
        project.projection.projectId,
        project.projection.lastSequence,
        path,
      );
      updateProject(result.project);
      onNotice(
        `Attached ${result.project.projection.project.repository?.name ?? 'folder'}.`,
      );
    } catch (error) {
      onError(
        error instanceof Error ? error.message : 'The folder was not attached.',
      );
    }
  };

  // A new agent pane, ready to type into. Named by number; the first
  // task it takes describes it well enough.
  const addAgent = async () => {
    const count = Object.keys(project.projection.agents).length + 1;
    try {
      const result = await createAgent(
        project.projection.projectId,
        project.projection.lastSequence,
        `Agent ${count}`,
        'neutral',
      );
      updateProject(result.project);
      const agentId = result.receipt.createdIds.agents?.[0];
      if (agentId) show(agentId);
    } catch (error) {
      onError(
        error instanceof Error ? error.message : 'The agent was not created.',
      );
    }
  };

  const trust = projectTrust(project.projection.project);
  // Points a document line, file range or element at the conversation you
  // are typing in: the active pane, else the first agent, else the
  // coordinator. Opens that pane and shows the chip.
  // Attaches to targetId's conversation when given (an agent id or
  // 'coordinator'), else to the active pane.
  const attachContext = (item: MessageContext, targetId?: string) => {
    const all = liveTargets(project);
    const active = openTargets[activeIndex];
    const named = targetId
      ? all.find((candidate) => liveTargetId(candidate) === targetId)
      : undefined;
    const chosen =
      named ??
      active ??
      all.find((candidate) => candidate.kind === 'agent') ??
      all[0];
    if (!chosen) return;
    const id = liveTargetId(chosen);
    show(id);
    setContexts((current) => {
      const existing = current[id] ?? [];
      if (
        existing.some(
          (entry) => entry.label === item.label && entry.detail === item.detail,
        )
      ) {
        return current;
      }
      return { ...current, [id]: [...existing, item].slice(-6) };
    });
    onNotice(`Attached ${item.label} to ${targetName(chosen)}.`);
  };

  // Keeps an idea from the conversation: appends it to a Plan section.
  const addToPlan = (text: string, sectionId: PlanSectionId = 'features') => {
    const document = project.projection.planDocument;
    const line = text.trim().replace(/\s+/g, ' ').slice(0, 500);
    const lines = document.sections[sectionId]?.lines ?? [];
    if (!line || lines.some((entry) => entry === line)) {
      onNotice(`Plan · ${PLAN_SECTIONS[sectionId].title} already has that.`);
      return;
    }
    void editPlanSection(
      project.projection.projectId,
      document.lastSequence,
      sectionId,
      [...lines, line],
    )
      .then((result) => {
        updateProject(result.project);
        openPanel('plan');
        onNotice(`Added to Plan · ${PLAN_SECTIONS[sectionId].title}.`);
      })
      .catch((error: unknown) =>
        onError(error instanceof Error ? error.message : 'It was not added.'),
      );
  };

  const targets = liveTargets(project);
  const openTargets = open
    .map((id) => targets.find((t) => liveTargetId(t) === id))
    .filter((t): t is LiveTarget => Boolean(t));
  const activeIndex = Math.min(active, Math.max(openTargets.length - 1, 0));

  const updateProject = (next: ProjectResponse) => {
    setProject(next);
    void listProjects()
      .then((list) => onProjects(list.projects))
      .catch(() => undefined);
  };
  // Stays current without a Refresh button, and says in the tab title
  // (and, if asked, a notification) when something needs you or ends.
  useProjectSync(project, updateProject);
  const [notify, toggleNotify] = useNotifyPreference();
  useAttentionSignals(project, notify);
  const show = (id: string) => {
    const index = open.indexOf(id);
    if (index >= 0) {
      setActive(index);
      return;
    }
    setOpen((current) => {
      const next = [...current, id];
      return next.length > MAX_PANES
        ? next.slice(next.length - MAX_PANES)
        : next;
    });
    setActive(Math.min(open.length, MAX_PANES - 1));
  };
  const close = (id: string) =>
    setOpen((current) => current.filter((item) => item !== id));

  const attention = project.summary.attention;
  // What the work is and where it stands: one click from the conversation.
  const sections: Array<{ id: Panel; label: string; note: string }> = [
    { id: 'brief', label: 'Overview', note: briefNote(project) },
    { id: 'plan', label: 'Plan', note: planNote(project) },
    { id: 'rules', label: 'Rules', note: rulesNote(project) },
    { id: 'map', label: 'Map', note: 'who does what, and what waits' },
    { id: 'artifacts', label: 'Files', note: artifactsNote(project) },
    {
      id: 'prompts',
      label: 'Prompts',
      note: 'what you asked, and what came of it',
    },
    {
      id: 'inbox',
      label: 'Inbox',
      note: inboxNote(project),
    },
    {
      id: 'usage',
      label: 'Usage',
      note: usageNote(project),
    },
  ];
  // Everything else, a click further away.
  const more: Array<{ id: Panel; label: string; note: string }> = [
    { id: 'method', label: 'Playbook', note: methodNote(project) },
    { id: 'agents', label: 'Agents', note: agentsNote(project) },
    {
      id: 'history',
      label: 'History',
      note: `${project.projection.lastSequence} recorded`,
    },
  ];
  const wide = detail !== undefined && WIDE_PANELS.includes(detail);

  return (
    <div
      className={`ws ${sideOpen ? 'has-side' : ''} ${detail ? 'has-detail' : ''} ${wide ? 'is-wide' : ''}`}
    >
      <a className="skip-link" href="#panes">
        Skip to conversation
      </a>
      <header className="ws-header">
        <button
          type="button"
          className="explorer-toggle"
          aria-pressed={sideOpen}
          aria-label={sideOpen ? 'Hide sidebar' : 'Show sidebar'}
          onClick={() => setSideOpen((value) => !value)}
        >
          <span className="brand-mark small" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span aria-hidden="true">☰</span>
        </button>
        <h1 className="app-title">{project.projection.project.name}</h1>
        {project.runtime.mode === 'live' ? null : (
          <span
            className={`mode-badge mode-${project.runtime.mode}`}
            title={runtimeNote(project.runtime)}
          >
            {runtimeLabel(project.runtime)}
          </span>
        )}
        <span
          className={`pane-state work-${project.summary.status}`}
          title="What the project is doing right now"
        >
          {statusLabels[project.summary.status]}
        </span>
        <div className="app-actions">
          <PlanChips />
          <button
            type="button"
            className="panel-button"
            aria-pressed={detail === 'review'}
            title="What changed, task by task, beside the conversation"
            onClick={() => togglePanel('review')}
          >
            Review
          </button>
          {attention ? (
            <button
              type="button"
              className="attention-chip"
              onClick={() =>
                show(
                  attention.kind === 'ask' || attention.kind === 'check_failed'
                    ? attention.agentId
                    : 'coordinator',
                )
              }
            >
              <span aria-hidden="true">!</span> {attention.label}
            </button>
          ) : null}
          {notificationsSupported() ? (
            <button
              type="button"
              className="quiet-button"
              aria-pressed={notify}
              title={
                notify
                  ? 'You get a notification when an agent needs you or finishes while this tab is in the background.'
                  : 'Get a notification when an agent needs you or finishes while this tab is in the background.'
              }
              onClick={() => {
                void toggleNotify().then(() => undefined);
              }}
            >
              {notify ? 'Notifying you' : 'Notify me'}
            </button>
          ) : null}
        </div>
      </header>

      {sideOpen ? (
        <aside className="ws-side" aria-label="Project">
          <button type="button" className="ws-back" onClick={onHome}>
            ← Projects
          </button>
          <div className="ws-repo">
            {repository ? (
              <>
                <span className="folder-mark is-repo" aria-hidden="true">
                  ⎇
                </span>
                <span className="ws-repo-name" title={repository.path}>
                  {repository.name}
                  {repository.branch ? (
                    <small> · {repository.branch}</small>
                  ) : null}
                </span>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => setPicking(true)}
                >
                  change
                </button>
              </>
            ) : (
              <>
                <span className="ws-repo-name muted">No folder attached</span>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => setPicking(true)}
                >
                  attach
                </button>
              </>
            )}
          </div>
          {picking ? (
            <FolderPicker
              initialPath={repository?.path}
              onPick={(path) => void attach(path)}
              onCancel={() => setPicking(false)}
            />
          ) : null}
          <h2 className="ws-side-title">Conversations</h2>
          <ul className="ws-list">
            {targets.map((target) => {
              const id = liveTargetId(target);
              const isOpen = open.includes(id);
              return (
                <li key={id} className={`category-${targetCategory(target)}`}>
                  <button
                    type="button"
                    aria-pressed={isOpen}
                    onClick={() => show(id)}
                  >
                    <span className="cat-dot" aria-hidden="true" />
                    <span className="ws-list-name">{targetName(target)}</span>
                    <small>
                      {target.kind === 'agent'
                        ? (outsideNote(project, target.agent) ??
                          workLabels[target.agent.work])
                        : 'plans with you'}
                    </small>
                  </button>
                </li>
              );
            })}
            <li className="ws-list-add">
              <button type="button" onClick={() => void addAgent()}>
                <span className="cat-dot" aria-hidden="true" />
                <span className="ws-list-name">New agent</span>
                <small>a pane you can type into</small>
              </button>
            </li>
          </ul>
          <h2 className="ws-side-title">Project</h2>
          <ul className="ws-list">
            {sections.map((section) => (
              <li key={section.id}>
                <button
                  type="button"
                  aria-pressed={detail === section.id}
                  onClick={() => togglePanel(section.id)}
                >
                  <span className="ws-list-name">{section.label}</span>
                  <small>{section.note}</small>
                </button>
              </li>
            ))}
          </ul>
          <details className="ws-more">
            <summary>
              Settings and more
              <small>
                {TRUST_POLICIES[trust].label}
                {project.projection.project.spendLimit
                  ? ` · ${formatUsd(project.projection.project.spendLimit.perTaskUsd)} per task`
                  : ''}
              </small>
            </summary>
            <label className="ws-trust" title={TRUST_POLICIES[trust].note}>
              <span>Asks</span>
              <select
                value={trust}
                aria-label="How often agents ask before acting"
                onChange={(event) => {
                  const next = TrustPolicySchema.parse(event.target.value);
                  void setTrust(
                    project.projection.projectId,
                    project.projection.lastSequence,
                    next,
                  )
                    .then((result) => {
                      updateProject(result.project);
                      onNotice(`${TRUST_POLICIES[next].label}.`);
                    })
                    .catch((error: unknown) =>
                      onError(
                        error instanceof Error
                          ? error.message
                          : 'The setting was not saved.',
                      ),
                    );
                }}
              >
                {TrustPolicySchema.options.map((policy) => (
                  <option key={policy} value={policy}>
                    {TRUST_POLICIES[policy].label}
                  </option>
                ))}
              </select>
            </label>
            <CommandRules
              project={project}
              onSaved={(result, note) => {
                updateProject(result);
                onNotice(note);
              }}
              onError={onError}
            />
            <SpendControl
              project={project}
              onSaved={(result, note) => {
                updateProject(result);
                onNotice(note);
              }}
              onError={onError}
            />
            <ul className="ws-list">
              {more.map((section) => (
                <li key={section.id}>
                  <button
                    type="button"
                    aria-pressed={detail === section.id}
                    onClick={() => togglePanel(section.id)}
                  >
                    <span className="ws-list-name">{section.label}</span>
                    <small>{section.note}</small>
                  </button>
                </li>
              ))}
            </ul>
          </details>
          {projects.length > 1 ? (
            <p className="ws-side-foot">
              {projects.length} projects ·{' '}
              <button type="button" className="link-button" onClick={onHome}>
                switch
              </button>
            </p>
          ) : null}
        </aside>
      ) : null}

      {openTargets.length > 1 || targets.length > 1 ? (
        <div
          className="pane-switcher"
          role="tablist"
          aria-label="Conversations"
        >
          {targets.map((target) => {
            const id = liveTargetId(target);
            const index = openTargets.findIndex((t) => liveTargetId(t) === id);
            const isOpen = index >= 0;
            return (
              <button
                type="button"
                role="tab"
                key={id}
                aria-selected={isOpen && index === activeIndex}
                className={`category-${targetCategory(target)} ${isOpen ? '' : 'is-closed'}`}
                onClick={() => show(id)}
              >
                <span className="cat-dot" aria-hidden="true" />
                {targetName(target)}
                {target.kind === 'agent' &&
                target.agent.work === 'needs_you' ? (
                  <b className="tab-badge">1</b>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}

      <main className="panes" id="panes" data-count={openTargets.length}>
        {openTargets.map((target, index) => (
          <div
            key={liveTargetId(target)}
            className={`pane-slot ${index === activeIndex ? 'is-active' : ''}`}
          >
            <LivePane
              project={project}
              target={target}
              canClose={openTargets.length > 1}
              onProject={updateProject}
              onClose={() => close(liveTargetId(target))}
              onOpenArtifact={openArtifact}
              onAddToPlan={addToPlan}
              onNeedFolder={() => {
                setSideOpen(true);
                setPicking(true);
              }}
              draft={drafts[liveTargetId(target)]}
              onDraftTaken={() =>
                setDrafts((current) => {
                  const next = { ...current };
                  delete next[liveTargetId(target)];
                  return next;
                })
              }
              context={contexts[liveTargetId(target)] ?? []}
              onContext={(next) =>
                setContexts((current) => ({
                  ...current,
                  [liveTargetId(target)]: next,
                }))
              }
            />
          </div>
        ))}
      </main>

      {reviewOpened ? (
        <aside
          className="detail detail-review"
          aria-label="Review"
          hidden={detail !== 'review'}
        >
          <header className="detail-header">
            <strong>Review</strong>
            <button
              type="button"
              className="pane-close"
              aria-label="Close Review"
              onClick={() => openPanel(undefined)}
            >
              ×
            </button>
          </header>
          <div className="review-slot">
            <ReviewView
              project={project}
              onAsk={(item, targetId) => attachContext(item, targetId)}
              onOpenAgent={(agentId) => show(agentId)}
              onOpenArtifact={(path) => openArtifact(path)}
              onProject={updateProject}
            />
          </div>
        </aside>
      ) : null}
      {detail === 'map' ? (
        <aside className="detail detail-map" aria-label="Map">
          <header className="detail-header">
            <strong>Map</strong>
            <button
              type="button"
              className="pane-close"
              aria-label="Close Map"
              onClick={() => openPanel(undefined)}
            >
              ×
            </button>
          </header>
          <div className="map-slot">
            <MapView
              project={project}
              onOpenAgent={(agentId) => show(agentId)}
              onOpenArtifact={(path) => openArtifact(path)}
              onOpenSection={() => openPanel('plan')}
              onAsk={attachContext}
            />
          </div>
        </aside>
      ) : null}
      {detail === 'prompts' ? (
        <aside className="detail detail-prompts" aria-label="Prompts">
          <header className="detail-header">
            <strong>Prompts</strong>
            <button
              type="button"
              className="pane-close"
              aria-label="Close Prompts"
              onClick={() => openPanel(undefined)}
            >
              ×
            </button>
          </header>
          <PromptsView
            project={project}
            onOpenRoom={(roomId) => show(roomId)}
            onRepeat={(roomId, text) => {
              setRepeatDraft({
                objective: text,
                ...(roomId !== 'coordinator' ? { agentId: roomId } : {}),
              });
              openPanel('inbox');
            }}
            onReuse={(roomId, text) => {
              setDrafts((current) => ({ ...current, [roomId]: text }));
              show(roomId);
            }}
          />
        </aside>
      ) : null}
      {detail === 'usage' ? (
        <aside className="detail detail-usage" aria-label="Usage">
          <header className="detail-header">
            <strong>Usage</strong>
            <button
              type="button"
              className="pane-close"
              aria-label="Close Usage"
              onClick={() => openPanel(undefined)}
            >
              ×
            </button>
          </header>
          <UsageView
            project={project}
            onOpenAgent={(agentId) => show(agentId)}
          />
        </aside>
      ) : null}
      {detail === 'rules' ? (
        <aside className="detail detail-rules" aria-label="Rules">
          <header className="detail-header">
            <strong>Rules</strong>
            <button
              type="button"
              className="pane-close"
              aria-label="Close Rules"
              onClick={() => openPanel(undefined)}
            >
              ×
            </button>
          </header>
          <RulesView
            project={project}
            onProject={updateProject}
            onError={onError}
            onOpenAgent={(agentId) => show(agentId)}
          />
        </aside>
      ) : null}
      {detail === 'inbox' ? (
        <aside className="detail detail-inbox" aria-label="Inbox">
          <header className="detail-header">
            <strong>Inbox</strong>
            <button
              type="button"
              className="pane-close"
              aria-label="Close Inbox"
              onClick={() => {
                setRepeatDraft(undefined);
                openPanel(undefined);
              }}
            >
              ×
            </button>
          </header>
          <InboxView
            project={project}
            draft={repeatDraft}
            onProject={updateProject}
            onError={onError}
            onOpenAgent={(agentId) => show(agentId)}
          />
        </aside>
      ) : null}
      {detail &&
      detail !== 'review' &&
      detail !== 'map' &&
      detail !== 'prompts' &&
      detail !== 'inbox' &&
      detail !== 'usage' &&
      detail !== 'rules' ? (
        <ProjectDetail
          item={detail}
          artifact={artifact}
          onSelectArtifact={setArtifact}
          project={project}
          busy={false}
          onProject={updateProject}
          onError={onError}
          onAsk={attachContext}
          onOpenArtifact={openArtifact}
          onOpenAgent={(agentId) => show(agentId)}
          onOpenSection={(item) => openPanel(item)}
          onClose={() => openPanel(undefined)}
        />
      ) : null}
    </div>
  );
}

function usageNote(project: ProjectResponse): string {
  const tokens = projectSpend(project.projection).total.tokens;
  return tokens
    ? `${formatTokens(tokens)} tokens so far`
    : 'no model calls yet';
}

function inboxNote(project: ProjectResponse): string {
  const fresh = unseenCount(project);
  const repeating = Object.values(project.projection.schedules ?? {}).filter(
    (schedule) => schedule.state === 'active',
  ).length;
  const parts = [
    fresh ? `${fresh} new` : 'results as work ends',
    repeating ? `${repeating} repeating` : undefined,
  ].filter(Boolean);
  return parts.join(' · ');
}

// An agent whose task an outside tool is doing says so in the list.
function outsideNote(
  project: ProjectResponse,
  agent: { readonly currentTaskId?: string | undefined; readonly work: string },
): string | undefined {
  if (!['waiting', 'working', 'needs_you'].includes(agent.work)) return;
  const task = agent.currentTaskId
    ? project.projection.tasks[agent.currentTaskId as never]
    : undefined;
  const outside = task?.outside;
  if (!outside) return;
  return outside.takenAt
    ? `With ${outside.client}`
    : agent.work === 'waiting'
      ? `Waiting · for ${outside.client}`
      : `Ready for ${outside.client}`;
}

// Per-task limits the menu offers, in dollars at list price.
const SPEND_LIMITS = [0.5, 1, 2, 5, 10, 25] as const;

// What this project has used so far, and the per-task limit. The limit
// stops a task once its list-price spend reaches it; plan and local work
// has no price, so it is not limited.
function SpendControl({
  project,
  onSaved,
  onError,
}: {
  project: ProjectResponse;
  onSaved: (next: ProjectResponse, note: string) => void;
  onError: (message: string) => void;
}) {
  const limit = project.projection.project.spendLimit?.perTaskUsd;
  const spend = projectSpend(project.projection);
  const onPlan =
    project.runtime.mode === 'live' &&
    (project.runtime.provider === 'chatgpt' ||
      project.runtime.provider === 'codex');
  const choices: number[] =
    limit === undefined || SPEND_LIMITS.includes(limit as never)
      ? [...SPEND_LIMITS]
      : [...SPEND_LIMITS, limit].sort((a, b) => a - b);
  const plannerPart =
    spend.planner.tokens > 0
      ? ` The Planner's part: ${describeSpend(spend.planner)}.`
      : '';
  return (
    <>
      <label
        className="ws-trust"
        title={
          onPlan
            ? 'Work on your ChatGPT plan has no per-token price, so the limit does not stop it.'
            : 'A task is stopped once it has used this much at list price. What it produced is kept. Local models have no price and are not limited.'
        }
      >
        <span>Limit</span>
        <select
          value={limit === undefined ? '' : String(limit)}
          aria-label="Most one task may spend before it is stopped"
          onChange={(event) => {
            const next =
              event.target.value === '' ? null : Number(event.target.value);
            void setSpendLimit(
              project.projection.projectId,
              project.projection.lastSequence,
              next,
            )
              .then((result) =>
                onSaved(
                  result.project,
                  next === null
                    ? 'No spending limit.'
                    : `Each task stops at ${formatUsd(next)}.`,
                ),
              )
              .catch((error: unknown) =>
                onError(
                  error instanceof Error
                    ? error.message
                    : 'The limit was not saved.',
                ),
              );
          }}
        >
          <option value="">No limit</option>
          {choices.map((amount) => (
            <option key={amount} value={String(amount)}>
              {formatUsd(amount)} per task
            </option>
          ))}
        </select>
      </label>
      <p
        className="ws-spend"
        title={`Every model call Harness made in this project, agents and Planner.${plannerPart} List price: no cache or plan discounts. Work done by an outside tool (Claude Code, Codex…) is billed by that tool and not counted here.`}
      >
        <span>Used</span>
        <span>{describeSpend(spend.total)}</span>
      </p>
    </>
  );
}

// The project's "don't ask again" rules, each removable.
function CommandRules({
  project,
  onSaved,
  onError,
}: {
  project: ProjectResponse;
  onSaved: (project: ProjectResponse, note: string) => void;
  onError: (message: string) => void;
}) {
  const rules = project.projection.project.commandRules ?? [];
  if (rules.length === 0) return null;
  return (
    <div className="ws-rules">
      <span>Runs without asking</span>
      <ul>
        {rules.map((rule) => (
          <li key={rule}>
            <code>{rule}</code>
            <button
              type="button"
              aria-label={`Ask again before ${rule}`}
              title="Ask again before this command"
              onClick={() =>
                void removeCommandRule(
                  project.projection.projectId,
                  project.projection.lastSequence,
                  rule,
                )
                  .then((result) =>
                    onSaved(result.project, `Asks again before ${rule}.`),
                  )
                  .catch((error: unknown) =>
                    onError(
                      error instanceof Error
                        ? error.message
                        : 'The rule was not removed.',
                    ),
                  )
              }
            >
              ×
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
