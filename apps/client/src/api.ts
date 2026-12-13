import {
  CommandResponseSchema,
  FolderListingSchema,
  HeadroomSchema,
  UsageReportSchema,
  RulesFileStatusSchema,
  type RulesFileStatus,
  type RulesFileTarget,
  type UsageReport,
  type Headroom,
  MessagesPageSchema,
  PromptsPageSchema,
  BriefFileStatusSchema,
  type BriefFileStatus,
  type Cadence,
  type PromptsPage,
  MethodDefinitionSchema,
  ProjectEventsPageSchema,
  ProjectListResponseSchema,
  ProjectResponseSchema,
  type AgentModel,
  type AgentEngine,
  type BriefFieldId,
  type MessageContext,
  type PlanSectionId,
  type ProjectFile,
  ProjectFileSchema,
  type RuntimeSettings,
  type RuntimeUpdate,
  type TrustPolicy,
  RuntimeSettingsSchema,
  ChatGptStatusSchema,
  type ChatGptStatus,
  type CommandResponse,
  type FolderListing,
  type MessagesPage,
  type MethodDefinition,
  type MethodSectionId,
  type ProjectEventsPage,
  type ProjectListResponse,
  type ProjectResponse,
  TaskDetailSchema,
  UndoPreviewSchema,
  UndoResponseSchema,
  type TaskDetail,
  type UndoPreview,
  type UndoResponse,
} from '@harness/contracts';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request(input: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, {
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as
      { error?: string; code?: string } | undefined;
    throw new ApiError(
      response.status,
      body?.error ?? `The local service returned ${response.status}.`,
      body?.code,
    );
  }
  return response;
}

// How much of each signed-in plan is left. Free to read.
export async function readHeadroom(): Promise<Headroom> {
  return HeadroomSchema.parse(await (await request('/api/headroom')).json());
}

// --- Projects, threads, agents (Increment 2.6) ------------------------------

export async function listProjects(): Promise<ProjectListResponse> {
  return ProjectListResponseSchema.parse(
    await (await request('/api/projects')).json(),
  );
}

export async function readProject(projectId: string): Promise<ProjectResponse> {
  return ProjectResponseSchema.parse(
    await (await request(`/api/projects/${projectId}`)).json(),
  );
}

export async function createProject(
  name: string,
  repositoryPath?: string,
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request('/api/projects', {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          name,
          ...(repositoryPath ? { repositoryPath } : {}),
        }),
      })
    ).json(),
  );
}

export async function listFolders(path?: string): Promise<FolderListing> {
  const suffix = path ? `?path=${encodeURIComponent(path)}` : '';
  return FolderListingSchema.parse(
    await (await request(`/api/folders${suffix}`)).json(),
  );
}

// A new, empty folder inside `parent`; returns its (empty) listing.
export async function createFolder(
  parent: string,
  name: string,
): Promise<FolderListing> {
  return FolderListingSchema.parse(
    await (
      await request('/api/folders', {
        method: 'POST',
        body: JSON.stringify({ parent, name }),
      })
    ).json(),
  );
}

export async function renameProject(
  projectId: string,
  expectedSequence: number,
  name: string,
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/name`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          name,
        }),
      })
    ).json(),
  );
}

export async function archiveProject(
  projectId: string,
  expectedSequence: number,
  archived: boolean,
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/archive`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          archived,
        }),
      })
    ).json(),
  );
}

// Permanent: the project and its whole history are removed.
export async function deleteProject(projectId: string): Promise<void> {
  await request(`/api/projects/${projectId}`, { method: 'DELETE' });
}

export async function attachRepository(
  projectId: string,
  expectedSequence: number,
  path: string,
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/repository`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          path,
        }),
      })
    ).json(),
  );
}

export async function readMessages(
  projectId: string,
  threadRef: string,
  query: { before?: number; after?: number; limit?: number } = {},
): Promise<MessagesPage> {
  const search = new URLSearchParams();
  if (query.before !== undefined) search.set('before', String(query.before));
  if (query.after !== undefined) search.set('after', String(query.after));
  if (query.limit !== undefined) search.set('limit', String(query.limit));
  const suffix = search.size ? `?${search.toString()}` : '';
  return MessagesPageSchema.parse(
    await (
      await request(
        `/api/projects/${projectId}/threads/${threadRef}/messages${suffix}`,
      )
    ).json(),
  );
}

// Everything you asked in a project, newest first, with the first answer.
export async function readPrompts(
  projectId: string,
  query: {
    q?: string | undefined;
    before?: number | undefined;
    limit?: number | undefined;
  } = {},
): Promise<PromptsPage> {
  const search = new URLSearchParams();
  if (query.q) search.set('q', query.q);
  if (query.before !== undefined) search.set('before', String(query.before));
  if (query.limit !== undefined) search.set('limit', String(query.limit));
  const suffix = search.size ? `?${search.toString()}` : '';
  return PromptsPageSchema.parse(
    await (await request(`/api/projects/${projectId}/prompts${suffix}`)).json(),
  );
}

export async function postMessage(
  projectId: string,
  threadRef: string,
  input: {
    expectedSequence: number;
    body: string;
    intent: 'chat' | 'start_work';
    context?: readonly MessageContext[];
    commandId?: string;
  },
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(
        `/api/projects/${projectId}/threads/${threadRef}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({
            commandId: input.commandId ?? crypto.randomUUID(),
            expectedSequence: input.expectedSequence,
            body: input.body,
            intent: input.intent,
            ...(input.context?.length ? { context: input.context } : {}),
          }),
        },
      )
    ).json(),
  );
}

export async function stopAgent(
  projectId: string,
  agentId: string,
  expectedSequence: number,
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/agents/${agentId}/stop`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
        }),
      })
    ).json(),
  );
}

export async function createAgent(
  projectId: string,
  expectedSequence: number,
  name: string,
  category: 'interface' | 'orchestration' | 'verification' | 'neutral',
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/agents`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          name,
          category,
        }),
      })
    ).json(),
  );
}

export async function setTrust(
  projectId: string,
  expectedSequence: number,
  trust: TrustPolicy,
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/trust`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          trust,
        }),
      })
    ).json(),
  );
}

// null removes the limit.
export async function setSpendLimit(
  projectId: string,
  expectedSequence: number,
  perTaskUsd: number | null,
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/spend-limit`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          perTaskUsd,
        }),
      })
    ).json(),
  );
}

export async function renameAgent(
  projectId: string,
  agentId: string,
  expectedSequence: number,
  name: string,
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/agents/${agentId}/name`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          name,
        }),
      })
    ).json(),
  );
}

export async function setAgentModel(
  projectId: string,
  agentId: string,
  expectedSequence: number,
  choice: {
    model?: AgentModel;
    endpointModel?: string;
    engine?: AgentEngine | null;
  },
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/agents/${agentId}/model`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          ...choice,
        }),
      })
    ).json(),
  );
}

export async function advanceAgent(
  projectId: string,
  agentId: string,
  expectedSequence: number,
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/agents/${agentId}/advance`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
        }),
      })
    ).json(),
  );
}

export type AskTrust = 'once' | 'task' | 'command' | 'edits';

// Takes back a "don't ask again" rule.
export async function removeCommandRule(
  projectId: string,
  expectedSequence: number,
  rule: string,
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/command-rules/remove`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          rule,
        }),
      })
    ).json(),
  );
}

export async function decideAsk(
  projectId: string,
  agentId: string,
  askId: string,
  expectedSequence: number,
  decision: 'approved' | 'denied',
  trust: AskTrust = 'once',
  note?: string,
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(
        `/api/projects/${projectId}/agents/${agentId}/asks/${askId}`,
        {
          method: 'POST',
          body: JSON.stringify({
            commandId: crypto.randomUUID(),
            expectedSequence,
            decision,
            trust,
            ...(note ? { note } : {}),
          }),
        },
      )
    ).json(),
  );
}

export async function decideProposal(
  projectId: string,
  proposalId: string,
  expectedSequence: number,
  decision: 'approved' | 'denied' | 'dismissed',
  // For a plan: Harness's own agents, or Claude Code / Codex over MCP.
  handTo?: 'harness' | 'outside',
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/proposals/${proposalId}`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          decision,
          ...(handTo ? { handTo } : {}),
        }),
      })
    ).json(),
  );
}

export async function listMethods(): Promise<MethodDefinition[]> {
  const body = (await (await request('/api/methods')).json()) as {
    methods?: unknown;
  };
  return MethodDefinitionSchema.array().parse(body.methods);
}

export async function applyMethod(
  projectId: string,
  expectedSequence: number,
  method: { catalogId: string; catalogVersion: string },
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/method`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          ...method,
        }),
      })
    ).json(),
  );
}

export async function overrideMethod(
  projectId: string,
  expectedSequence: number,
  sectionId: MethodSectionId,
  value: string[],
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/method/overrides`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          sectionId,
          value,
        }),
      })
    ).json(),
  );
}

export async function resetMethod(
  projectId: string,
  expectedSequence: number,
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/method/reset`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
        }),
      })
    ).json(),
  );
}

export async function editPlanSection(
  projectId: string,
  expectedSequence: number,
  sectionId: PlanSectionId,
  lines: string[],
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/plan/sections`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          sectionId,
          lines,
        }),
      })
    ).json(),
  );
}

export async function updateBriefField(
  projectId: string,
  expectedSequence: number,
  fieldId: BriefFieldId,
  action: 'confirm' | 'correct' | 'skip',
  value?: string,
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/brief/fields/${fieldId}`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          action,
          ...(value ? { value } : {}),
        }),
      })
    ).json(),
  );
}

// What is at the Overview's path in the folder now.
export async function readBriefFile(
  projectId: string,
  path: string,
): Promise<BriefFileStatus> {
  return BriefFileStatusSchema.parse(
    await (
      await request(
        `/api/projects/${projectId}/brief/file?path=${encodeURIComponent(path)}`,
      )
    ).json(),
  );
}

// Saves the Overview you were shown; replaceDigest agrees to replace the
// file you saw there.
export async function writeBriefFile(
  projectId: string,
  input: {
    expectedSequence: number;
    path: string;
    digest: string;
    replaceDigest?: string | undefined;
  },
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/brief/file`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence: input.expectedSequence,
          path: input.path,
          digest: input.digest,
          ...(input.replaceDigest
            ? { replaceDigest: input.replaceDigest }
            : {}),
        }),
      })
    ).json(),
  );
}

export async function readUsage(
  projectId: string,
  days: number,
  outside = false,
): Promise<UsageReport> {
  return UsageReportSchema.parse(
    await (
      await request(
        `/api/projects/${projectId}/usage?days=${days}${outside ? '&outside=1' : ''}`,
      )
    ).json(),
  );
}

export async function createSchedule(
  projectId: string,
  input: {
    expectedSequence: number;
    agentId: string;
    objective: string;
    cadence: Cadence;
  },
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/schedules`, {
        method: 'POST',
        body: JSON.stringify({ commandId: crypto.randomUUID(), ...input }),
      })
    ).json(),
  );
}

export async function changeSchedule(
  projectId: string,
  scheduleId: string,
  expectedSequence: number,
  action: 'pause' | 'resume' | 'remove',
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/schedules/${scheduleId}`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          action,
        }),
      })
    ).json(),
  );
}

export async function addRule(
  projectId: string,
  expectedSequence: number,
  text: string,
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/rules`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          text,
        }),
      })
    ).json(),
  );
}

export async function changeRule(
  projectId: string,
  ruleId: string,
  expectedSequence: number,
  action: 'accept' | 'dismiss' | 'edit' | 'remove',
  text?: string,
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/rules/${ruleId}`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedSequence,
          action,
          ...(text ? { text } : {}),
        }),
      })
    ).json(),
  );
}

export async function readRulesFile(
  projectId: string,
): Promise<RulesFileStatus> {
  return RulesFileStatusSchema.parse(
    await (await request(`/api/projects/${projectId}/rules/file`)).json(),
  );
}

export async function writeRulesFile(
  projectId: string,
  input: { path: RulesFileTarget; rulesDigest: string; fileDigest?: string },
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/rules/file`, {
        method: 'POST',
        body: JSON.stringify({ commandId: crypto.randomUUID(), ...input }),
      })
    ).json(),
  );
}

export async function decidePlanCheckIn(
  projectId: string,
  through: number,
  decision: 'apply' | 'ignore',
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/plan/check-in`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          through,
          decision,
        }),
      })
    ).json(),
  );
}

export async function markInboxSeen(
  projectId: string,
  through: number,
): Promise<CommandResponse> {
  return CommandResponseSchema.parse(
    await (
      await request(`/api/projects/${projectId}/inbox/seen`, {
        method: 'POST',
        body: JSON.stringify({ commandId: crypto.randomUUID(), through }),
      })
    ).json(),
  );
}

export async function readProjectFile(
  projectId: string,
  path: string,
): Promise<ProjectFile> {
  return ProjectFileSchema.parse(
    await (
      await request(
        `/api/projects/${projectId}/files?path=${encodeURIComponent(path)}`,
      )
    ).json(),
  );
}

export async function readRuntime(): Promise<RuntimeSettings> {
  return RuntimeSettingsSchema.parse(
    await (await request('/api/runtime')).json(),
  );
}

export async function updateRuntime(
  update: RuntimeUpdate,
): Promise<RuntimeSettings> {
  return RuntimeSettingsSchema.parse(
    await (
      await request('/api/runtime', {
        method: 'POST',
        body: JSON.stringify(update),
      })
    ).json(),
  );
}

// Sign in with ChatGPT. The service returns the authorize URL and keeps
// every token itself; the client only ever sees who is signed in.
export async function readChatGpt(): Promise<ChatGptStatus> {
  return ChatGptStatusSchema.parse(
    await (await request('/api/chatgpt')).json(),
  );
}

export async function startChatGptSignIn(): Promise<string> {
  const body = (await (
    await request('/api/chatgpt/sign-in', { method: 'POST' })
  ).json()) as { url?: string };
  if (!body.url?.startsWith('https://auth.openai.com/')) {
    throw new Error('The sign-in address was not from OpenAI.');
  }
  return body.url;
}

export async function signOutChatGpt(): Promise<RuntimeSettings> {
  return RuntimeSettingsSchema.parse(
    await (await request('/api/chatgpt/sign-out', { method: 'POST' })).json(),
  );
}

export async function listChatGptModels(): Promise<
  { slug: string; displayName: string }[]
> {
  const body = (await (await request('/api/chatgpt/models')).json()) as {
    models?: { slug: string; displayName: string }[];
  };
  return body.models ?? [];
}

export async function listRuntimeModels(): Promise<string[]> {
  const body = (await (await request('/api/runtime/models')).json()) as {
    models?: string[];
  };
  return body.models ?? [];
}

export async function writeProjectFile(
  projectId: string,
  path: string,
  content: string,
  expectedModifiedAt?: string,
): Promise<ProjectFile> {
  return ProjectFileSchema.parse(
    await (
      await request(`/api/projects/${projectId}/files`, {
        method: 'POST',
        body: JSON.stringify({
          path,
          content,
          ...(expectedModifiedAt ? { expectedModifiedAt } : {}),
        }),
      })
    ).json(),
  );
}

export function projectFileUrl(projectId: string, path: string): string {
  return `/api/projects/${projectId}/files/raw?path=${encodeURIComponent(path)}`;
}

export async function revealProjectFile(
  projectId: string,
  path: string,
  mode: 'reveal' | 'open' = 'reveal',
): Promise<void> {
  await request(`/api/projects/${projectId}/files/reveal`, {
    method: 'POST',
    body: JSON.stringify({ path, mode }),
  });
}

export async function readEvents(
  projectId: string,
  after = 0,
): Promise<ProjectEventsPage> {
  return ProjectEventsPageSchema.parse(
    await (
      await request(`/api/projects/${projectId}/events?after=${after}`)
    ).json(),
  );
}

// Every event, page by page, for views that walk the whole log.
export async function readAllEvents(
  projectId: string,
): Promise<ProjectEventsPage['events']> {
  const events: ProjectEventsPage['events'] = [];
  let after = 0;
  for (let page = 0; page < 50; page += 1) {
    const next = await readEvents(projectId, after);
    events.push(...next.events);
    if (!next.events.length || next.cursor <= after) break;
    after = next.cursor;
  }
  return events;
}

// Review reads of the attached folder. Shapes are the service's own and
// only ever displayed, so they are typed here rather than validated.
export interface SimilarFunction {
  readonly name: string;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
}

export interface SimilarPair {
  readonly kind: 'identical' | 'renamed' | 'near';
  readonly similarity: number;
  readonly a: SimilarFunction;
  readonly b: SimilarFunction;
  readonly diff: string;
  readonly differingLines: number;
  readonly touched: boolean;
  readonly inTests: boolean;
}

export async function readSimilarCode(projectId: string): Promise<{
  pairs: SimilarPair[];
  files: number;
  functions: number;
  truncated: boolean;
}> {
  return (await (
    await request(`/api/projects/${projectId}/review/similar`)
  ).json()) as {
    pairs: SimilarPair[];
    files: number;
    functions: number;
    truncated: boolean;
  };
}

export interface CommitSummary {
  readonly sha: string;
  readonly short: string;
  readonly author: string;
  readonly at: string;
  readonly subject: string;
  readonly files: readonly string[];
}

export interface CommitFile {
  readonly path: string;
  readonly diff: string;
  readonly added: number;
  readonly removed: number;
}

export async function readCommits(projectId: string): Promise<{
  available: boolean;
  commits: CommitSummary[];
  reason?: string;
}> {
  return (await (
    await request(`/api/projects/${projectId}/review/commits`)
  ).json()) as {
    available: boolean;
    commits: CommitSummary[];
    reason?: string;
  };
}

export async function readCommitDiff(
  projectId: string,
  sha: string,
): Promise<{ sha: string; files: CommitFile[] }> {
  return (await (
    await request(
      `/api/projects/${projectId}/review/commits/${encodeURIComponent(sha)}`,
    )
  ).json()) as { sha: string; files: CommitFile[] };
}

// --- Undo --------------------------------------------------------------------

// What undoing a task would do now: files put back or removed, and the
// ones that would be left alone and why. Changes nothing.
// A finished task's steps, read back after they left the live project.
export async function readTaskDetail(
  projectId: string,
  taskId: string,
): Promise<TaskDetail> {
  return TaskDetailSchema.parse(
    await (
      await request(
        `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/detail`,
      )
    ).json(),
  );
}

export async function previewUndo(
  projectId: string,
  taskId: string,
): Promise<UndoPreview> {
  return UndoPreviewSchema.parse(
    await (
      await request(
        `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/undo`,
      )
    ).json(),
  );
}

export async function undoTask(
  projectId: string,
  taskId: string,
  paths?: readonly string[],
): Promise<UndoResponse> {
  return UndoResponseSchema.parse(
    await (
      await request(
        `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/undo`,
        {
          method: 'POST',
          body: JSON.stringify({
            commandId: crypto.randomUUID(),
            ...(paths ? { paths } : {}),
          }),
        },
      )
    ).json(),
  );
}
