// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectResponse, UndoResponse } from '@harness/contracts';
import { previewUndo, undoTask } from './api';
import { UndoPanel } from './undo-panel';

vi.mock('./api', () => ({
  previewUndo: vi.fn(),
  undoTask: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const project = { projection: {} } as unknown as ProjectResponse;

function setup(path?: string) {
  vi.mocked(previewUndo).mockResolvedValue({
    files: [
      { path: 'README.md', action: 'restored' },
      { path: 'invoices.ts', action: 'removed' },
    ],
    skipped: [
      {
        path: 'app.ts',
        reason: 'Changed again since this task, so it was left as it is.',
      },
    ],
  });
  vi.mocked(undoTask).mockResolvedValue({
    project,
    undo: { message: 'Undid "Add invoices": put back README.md.' },
  } as unknown as UndoResponse);
  const onProject = vi.fn();
  render(
    <UndoPanel
      projectId="project_1"
      taskId="task_1"
      taskTitle="Add invoices"
      availability={{ kind: 'ready' }}
      undone={[]}
      onProject={onProject}
      {...(path ? { path } : {})}
    />,
  );
  return { onProject, user: userEvent.setup() };
}

describe('Undo in Review', () => {
  it('shows what will happen before doing it, then does exactly that', async () => {
    const { onProject, user } = setup();
    await user.click(screen.getByRole('button', { name: 'Undo this task' }));
    expect(
      await screen.findByText(/Put these files back as they were before/),
    ).toBeTruthy();
    expect(screen.getByText('removed — the task created it')).toBeTruthy();
    expect(screen.getByText(/Changed again since this task/)).toBeTruthy();
    expect(undoTask).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Undo 2 files' }));
    expect(undoTask).toHaveBeenCalledWith('project_1', 'task_1', undefined);
    expect(onProject).toHaveBeenCalledWith(project);
    expect(await screen.findByRole('status')).toBeTruthy();
    expect(screen.getByText(/^Undid "Add invoices"/)).toBeTruthy();
  });

  it('undoes one file when opened from that file', async () => {
    const { user } = setup('invoices.ts');
    await user.click(screen.getByRole('button', { name: 'Undo this file' }));
    expect(
      await screen.findByRole('button', { name: 'Undo 1 file' }),
    ).toBeTruthy();
    expect(screen.queryByText('README.md')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Undo 1 file' }));
    expect(undoTask).toHaveBeenCalledWith('project_1', 'task_1', [
      'invoices.ts',
    ]);
  });

  it('cancelling changes nothing', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'Undo this task' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(undoTask).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Undo this task' })).toBeTruthy();
  });

  it('says why when there is nothing to undo from', () => {
    render(
      <UndoPanel
        projectId="project_1"
        taskId="task_1"
        taskTitle="Add invoices"
        availability={{ kind: 'none', reason: 'Undo was not available.' }}
        undone={[]}
        onProject={() => undefined}
      />,
    );
    expect(screen.getByText('Undo was not available.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
