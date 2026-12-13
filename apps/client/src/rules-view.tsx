import { useEffect, useState } from 'react';
import {
  RULE_TEXT_MAX,
  RULES_ACTIVE_MAX,
  activeRules,
  type ProjectResponse,
  type RulesFileStatus,
} from '@harness/contracts';
import { addRule, changeRule, readRulesFile, writeRulesFile } from './api';
import { InlineMarkdown } from './markdown';
import { keptRules, proposedRules, type RuleRow } from './rules-model';

// What agents learned about this project, kept short. Every agent reads
// the accepted rules before each task; agents suggest new ones at the end
// of their work, and nothing reaches the next agent until you accept it.

type Action = 'accept' | 'dismiss' | 'edit' | 'remove';

export function RulesView({
  project,
  onProject,
  onError,
  onOpenAgent,
}: {
  project: ProjectResponse;
  onProject: (next: ProjectResponse) => void;
  onError: (message: string) => void;
  onOpenAgent: (agentId: string) => void;
}) {
  const projectId = project.projection.projectId;
  const waiting = proposedRules(project);
  const kept = keptRules(project);
  const [busy, setBusy] = useState<string>();

  const act = async (row: RuleRow, action: Action, text?: string) => {
    setBusy(row.rule.id);
    try {
      const result = await changeRule(
        projectId,
        row.rule.id,
        row.rule.lastSequence,
        action,
        text,
      );
      onProject(result.project);
      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Not changed.');
      return false;
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <div className="rules-view">
      <p className="rules-intro">
        Every agent reads these before it starts a task, on any model. When an
        agent learns something about this project, it suggests a rule here.
      </p>
      {waiting.length ? (
        <section className="rules-section" aria-label="Suggested rules">
          <h3>To review · {waiting.length}</h3>
          <ul className="rules-list">
            {waiting.map((row) => (
              <RuleItem
                key={row.rule.id}
                row={row}
                busy={busy === row.rule.id}
                onOpenAgent={onOpenAgent}
                actions={[
                  { label: 'Accept', action: 'accept', primary: true },
                  { label: 'Edit', action: 'edit' },
                  { label: 'Dismiss', action: 'dismiss' },
                ]}
                // Edited suggestions are accepted with your words.
                saveAs="accept"
                onAct={act}
              />
            ))}
          </ul>
        </section>
      ) : null}
      <section className="rules-section" aria-label="Rules">
        <h3>
          Rules · {kept.length} of {RULES_ACTIVE_MAX}
        </h3>
        {kept.length ? (
          <ul className="rules-list">
            {kept.map((row) => (
              <RuleItem
                key={row.rule.id}
                row={row}
                busy={busy === row.rule.id}
                onOpenAgent={onOpenAgent}
                actions={[
                  { label: 'Edit', action: 'edit' },
                  { label: 'Remove', action: 'remove' },
                ]}
                saveAs="edit"
                onAct={act}
              />
            ))}
          </ul>
        ) : (
          <p className="rules-note">
            No rules yet. Write one below, or accept one an agent suggests. Good
            rules are short and specific: “Run npm run build before the tests”,
            “Never edit files in generated/”.
          </p>
        )}
        <AddRule
          project={project}
          full={kept.length >= RULES_ACTIVE_MAX}
          onProject={onProject}
          onError={onError}
        />
      </section>
      <RulesFolder project={project} onProject={onProject} onError={onError} />
    </div>
  );
}

// The rules in AGENTS.md and CLAUDE.md, for when you use Codex or Claude
// Code directly. Saved only when you choose, and only Harness's own block.
function RulesFolder({
  project,
  onProject,
  onError,
}: {
  project: ProjectResponse;
  onProject: (next: ProjectResponse) => void;
  onError: (message: string) => void;
}) {
  const projectId = project.projection.projectId;
  const folder = project.projection.project.repository?.path;
  // Checked again whenever a rule changes, and after each save.
  const rulesKey = activeRules(project.projection.rules)
    .map((rule) => `${rule.id}:${String(rule.lastSequence)}`)
    .join(',');
  const [status, setStatus] = useState<RulesFileStatus>();
  const [checks, setChecks] = useState(0);
  const [saving, setSaving] = useState<string>();
  useEffect(() => {
    if (!folder) return;
    let active = true;
    readRulesFile(projectId)
      .then((next) => {
        if (active) setStatus(next);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [projectId, folder, rulesKey, checks]);

  if (!folder) {
    return (
      <section className="rules-section" aria-label="Rules in the folder">
        <h3>In the folder</h3>
        <p className="rules-note">
          Attach a folder to save the rules into AGENTS.md and CLAUDE.md.
        </p>
      </section>
    );
  }
  const hasRules = Boolean(status?.block);
  const save = async (path: RulesFileStatus['files'][number]) => {
    if (!status) return;
    setSaving(path.path);
    try {
      const result = await writeRulesFile(projectId, {
        path: path.path,
        rulesDigest: status.rulesDigest,
        ...(path.digest ? { fileDigest: path.digest } : {}),
      });
      onProject(result.project);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'It was not saved.');
    } finally {
      setSaving(undefined);
      setChecks((count) => count + 1);
    }
  };
  return (
    <section className="rules-section" aria-label="Rules in the folder">
      <h3>In the folder</h3>
      <p className="rules-note">
        For Claude Code (reads CLAUDE.md) and Codex (reads AGENTS.md) used
        outside Harness. Harness writes only its own marked section; the rest of
        each file stays as you wrote it.
      </p>
      {status ? (
        <ul className="rules-files">
          {status.files.map((file) => {
            const [label, action] =
              file.state === 'same'
                ? ['Up to date', undefined]
                : file.state === 'nothing'
                  ? ['No rules to save', undefined]
                  : file.state === 'missing'
                    ? ['Not there yet', 'Create']
                    : hasRules
                      ? ['Not up to date', 'Update']
                      : ['Still has rules you removed', 'Take them out'];
            return (
              <li key={file.path} className={`rules-file state-${file.state}`}>
                <code>{file.path}</code>
                <span>{label}</span>
                {action ? (
                  <button
                    type="button"
                    className="secondary-action small"
                    disabled={saving !== undefined}
                    onClick={() => void save(file)}
                  >
                    {saving === file.path ? 'Saving…' : action}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {hasRules ? (
        <details className="rules-preview">
          <summary>What gets written</summary>
          <pre>{status!.block}</pre>
        </details>
      ) : null}
    </section>
  );
}

function RuleItem({
  row,
  busy,
  actions,
  saveAs,
  onAct,
  onOpenAgent,
}: {
  row: RuleRow;
  busy: boolean;
  actions: Array<{ label: string; action: Action; primary?: boolean }>;
  saveAs: 'accept' | 'edit';
  onAct: (row: RuleRow, action: Action, text?: string) => Promise<boolean>;
  onOpenAgent: (agentId: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(row.rule.text);
  const { rule } = row;

  if (editing) {
    const trimmed = text.trim();
    const save = async () => {
      if (!trimmed) return;
      if (saveAs === 'edit' && trimmed === rule.text) {
        setEditing(false);
        return;
      }
      if (await onAct(row, saveAs, trimmed)) setEditing(false);
    };
    return (
      <li className="rule-row is-editing">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <textarea
            aria-label="Rule"
            rows={2}
            value={text}
            maxLength={RULE_TEXT_MAX}
            autoFocus
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void save();
              }
              if (event.key === 'Escape') {
                setText(rule.text);
                setEditing(false);
              }
            }}
          />
          <div className="rule-actions">
            <button
              type="submit"
              className="primary-action small"
              disabled={busy || !trimmed}
            >
              {saveAs === 'accept' ? 'Accept' : 'Save'}
            </button>
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setText(rule.text);
                setEditing(false);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      </li>
    );
  }

  return (
    <li className={`rule-row state-${rule.state}`}>
      <p className="rule-text">
        <InlineMarkdown text={rule.text} />
      </p>
      <p className="rule-meta">
        {rule.source === 'agent' && rule.agentId ? (
          <button
            type="button"
            className="link-button"
            onClick={() => onOpenAgent(rule.agentId!)}
          >
            {row.from}
          </button>
        ) : (
          row.from
        )}
        {row.taskTitle ? ` · after “${row.taskTitle}”` : ''}
      </p>
      <div className="rule-actions">
        {actions.map(({ label, action, primary }) => (
          <button
            key={action}
            type="button"
            className={primary ? 'primary-action small' : 'link-button'}
            disabled={busy}
            onClick={() =>
              action === 'edit' ? setEditing(true) : void onAct(row, action)
            }
          >
            {label}
          </button>
        ))}
      </div>
    </li>
  );
}

function AddRule({
  project,
  full,
  onProject,
  onError,
}: {
  project: ProjectResponse;
  full: boolean;
  onProject: (next: ProjectResponse) => void;
  onError: (message: string) => void;
}) {
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const trimmed = text.trim();
  const save = async () => {
    if (!trimmed) return;
    setSaving(true);
    try {
      const result = await addRule(
        project.projection.projectId,
        project.projection.lastSequence,
        trimmed,
      );
      onProject(result.project);
      setText('');
    } catch (error) {
      onError(error instanceof Error ? error.message : 'It was not added.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <form
      className="rule-add"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <input
        aria-label="New rule"
        value={text}
        maxLength={RULE_TEXT_MAX}
        disabled={full}
        placeholder={
          full ? 'Remove a rule to add another' : 'Add a rule for every agent'
        }
        onChange={(event) => setText(event.target.value)}
      />
      <button
        type="submit"
        className="secondary-action small"
        disabled={full || saving || !trimmed}
      >
        Add
      </button>
    </form>
  );
}
