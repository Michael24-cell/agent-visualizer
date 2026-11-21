import { useState } from 'react';
import type { ProjectResponse, UndoPreview } from '@harness/contracts';
import { previewUndo, undoTask } from './api';
import type { UndoAvailability } from './review-model';

// Undo for one task, or one file of it. Asks the service what would
// happen first — which files go back, which are left alone and why — and
// only then offers the button, named for what it does.

type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'checking' }
  | { readonly kind: 'confirm'; readonly preview: UndoPreview }
  | { readonly kind: 'undoing'; readonly preview: UndoPreview }
  | { readonly kind: 'done'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string };

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

export function UndoPanel({
  projectId,
  taskId,
  taskTitle,
  availability,
  path,
  undone,
  onProject,
}: {
  projectId: string;
  taskId: string;
  taskTitle: string;
  availability: UndoAvailability;
  // One file of the task; without it, the whole task.
  path?: string;
  // Paths Undo has already put back.
  undone: readonly string[];
  onProject: (next: ProjectResponse) => void;
}) {
  // The phase belongs to one task or file; looking at another starts over.
  const target = `${taskId}:${path ?? ''}`;
  const [state, setState] = useState<{ target: string; phase: Phase }>({
    target,
    phase: { kind: 'idle' },
  });
  const phase: Phase = state.target === target ? state.phase : { kind: 'idle' };
  const setPhase = (next: Phase) => setState({ target, phase: next });

  if (availability.kind === 'none') {
    return <p className="undo-note muted">{availability.reason}</p>;
  }
  if (availability.kind === 'running') {
    return (
      <p className="undo-note muted">
        This task is still running. Stop it to undo what it changed.
      </p>
    );
  }

  const only = (preview: UndoPreview): UndoPreview =>
    path
      ? {
          files: preview.files.filter((file) => file.path === path),
          skipped: preview.skipped.filter((item) => item.path === path),
        }
      : preview;

  const check = async () => {
    setPhase({ kind: 'checking' });
    try {
      setPhase({
        kind: 'confirm',
        preview: only(await previewUndo(projectId, taskId)),
      });
    } catch (cause) {
      setPhase({
        kind: 'error',
        message: cause instanceof Error ? cause.message : 'Could not check.',
      });
    }
  };

  const run = async (preview: UndoPreview) => {
    setPhase({ kind: 'undoing', preview });
    try {
      const response = await undoTask(
        projectId,
        taskId,
        path ? [path] : undefined,
      );
      onProject(response.project);
      setPhase({ kind: 'done', message: response.undo.message });
    } catch (cause) {
      setPhase({
        kind: 'error',
        message: cause instanceof Error ? cause.message : 'Undo failed.',
      });
    }
  };

  const label = path ? 'Undo this file' : 'Undo this task';
  const already = path ? undone.includes(path) : false;

  if (phase.kind === 'idle' || phase.kind === 'checking') {
    // A file already put back has nothing left to undo; the change view
    // says so itself.
    if (already) return null;
    return (
      <div className="undo-panel">
        <button
          type="button"
          className="secondary-action small"
          disabled={phase.kind === 'checking'}
          onClick={() => void check()}
        >
          {phase.kind === 'checking' ? 'Checking…' : label}
        </button>
        {!path && undone.length ? (
          <span className="muted">
            {' '}
            {plural(undone.length, 'file', 'files')} undone so far
          </span>
        ) : null}
      </div>
    );
  }

  if (phase.kind === 'done' || phase.kind === 'error') {
    return (
      <div
        className={`undo-panel undo-${phase.kind}`}
        role={phase.kind === 'error' ? 'alert' : 'status'}
      >
        <p className="undo-message">{phase.message}</p>
        <button
          type="button"
          className="link-button"
          onClick={() => setPhase({ kind: 'idle' })}
        >
          {phase.kind === 'error' ? 'Try again' : 'Done'}
        </button>
      </div>
    );
  }

  const { preview } = phase;
  const count = preview.files.length;
  return (
    <div className="undo-panel undo-confirm" role="group" aria-label={label}>
      {count ? (
        <>
          <p>
            Put {count === 1 ? 'this file' : 'these files'} back as{' '}
            {count === 1 ? 'it was' : 'they were'} before “{taskTitle}”:
          </p>
          <ul className="undo-files">
            {preview.files.map((file) => (
              <li key={file.path}>
                <code>{file.path}</code>{' '}
                <span className="muted">
                  {file.action === 'restored'
                    ? 'put back'
                    : 'removed — the task created it'}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>Nothing here can be undone.</p>
      )}
      {preview.skipped.length ? (
        <>
          <p>Left as is:</p>
          <ul className="undo-files">
            {preview.skipped.map((item) => (
              <li key={item.path}>
                <code>{item.path}</code>{' '}
                <span className="muted">{item.reason}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <div className="undo-actions">
        {count ? (
          <button
            type="button"
            className="primary-action small"
            disabled={phase.kind === 'undoing'}
            onClick={() => void run(preview)}
          >
            {phase.kind === 'undoing'
              ? 'Undoing…'
              : `Undo ${plural(count, 'file', 'files')}`}
          </button>
        ) : null}
        <button
          type="button"
          className="secondary-action small"
          disabled={phase.kind === 'undoing'}
          onClick={() => setPhase({ kind: 'idle' })}
        >
          {count ? 'Cancel' : 'Close'}
        </button>
      </div>
      {count ? (
        <p className="muted undo-fine">
          Only these files change. Your git history and staged changes are not
          touched.
        </p>
      ) : null}
    </div>
  );
}
