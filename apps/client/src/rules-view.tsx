import { useState } from 'react';
import {
  RULE_TEXT_MAX,
  RULES_ACTIVE_MAX,
  type ProjectResponse,
} from '@harness/contracts';
import { addRule, changeRule } from './api';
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
    </div>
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
