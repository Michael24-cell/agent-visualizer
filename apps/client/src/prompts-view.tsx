import { useEffect, useMemo, useRef, useState } from 'react';
import type { PromptEntry, ProjectResponse } from '@harness/contracts';
import { readPrompts } from './api';
import { promptOutcomes, taskStateLabel } from './prompt-outcome';

// Everything you asked in this project, newest first. Each prompt shows
// where it went, the first answer, and what the work it started changed.
// Reuse puts it back in that room's message box.

const PAGE = 30;

function when(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return sameDay
    ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function PromptsView({
  project,
  onReuse,
  onOpenRoom,
  onRepeat,
}: {
  project: ProjectResponse;
  onReuse: (roomId: string, text: string) => void;
  onOpenRoom: (roomId: string) => void;
  // Opens the inbox's repeat form with this prompt filled in.
  onRepeat?: (roomId: string, text: string) => void;
}) {
  const projectId = project.projection.projectId;
  const [query, setQuery] = useState('');
  const [prompts, setPrompts] = useState<PromptEntry[]>();
  const [older, setOlder] = useState<number>();
  const [error, setError] = useState<string>();
  const [expanded, setExpanded] = useState<string>();
  // Only the newest request's answer is shown, however fast you type.
  const latest = useRef(0);
  // New messages anywhere in the project mean the first page is stale.
  const messageCount = Object.values(project.projection.threads).reduce(
    (sum, thread) => sum + thread.messageCount,
    0,
  );
  const outcome = useMemo(() => promptOutcomes(project), [project]);

  useEffect(() => {
    const ticket = ++latest.current;
    const timer = setTimeout(
      () => {
        readPrompts(projectId, { q: query.trim() || undefined, limit: PAGE })
          .then((page) => {
            if (ticket !== latest.current) return;
            setPrompts(page.prompts);
            setOlder(page.olderCursor);
            setError(undefined);
          })
          .catch((reason: unknown) => {
            if (ticket !== latest.current) return;
            setError(
              reason instanceof Error
                ? reason.message
                : 'Prompts did not load.',
            );
          });
      },
      query ? 250 : 0,
    );
    return () => clearTimeout(timer);
  }, [projectId, query, messageCount]);

  const loadOlder = () => {
    if (older === undefined) return;
    const ticket = latest.current;
    void readPrompts(projectId, {
      q: query.trim() || undefined,
      limit: PAGE,
      before: older,
    })
      .then((page) => {
        if (ticket !== latest.current) return;
        setPrompts((current) => [...(current ?? []), ...page.prompts]);
        setOlder(page.olderCursor);
      })
      .catch(() => setError('Older prompts did not load.'));
  };

  return (
    <div className="prompts-view">
      <label className="prompts-search">
        <span className="visually-hidden">Search your prompts</span>
        <input
          type="search"
          value={query}
          placeholder="Search what you asked"
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {error ? (
        <p className="prompts-empty" role="alert">
          {error}
        </p>
      ) : null}
      {prompts === undefined && !error ? (
        <p className="prompts-empty">Loading…</p>
      ) : null}
      {prompts?.length === 0 ? (
        <p className="prompts-empty">
          {query
            ? `Nothing you asked mentions “${query.trim()}”.`
            : 'Nothing asked yet. What you send in any conversation shows up here.'}
        </p>
      ) : null}
      <ol className="prompts-list">
        {prompts?.map((entry) => {
          const { message, reply } = entry;
          const result = outcome(message);
          const open = expanded === message.id;
          const long = message.body.length > 220 || message.body.includes('\n');
          return (
            <li key={message.id} className="prompt-row">
              <div className="prompt-meta">
                <button
                  type="button"
                  className="prompt-room"
                  title={`Open ${result.room}`}
                  onClick={() => onOpenRoom(result.roomId)}
                >
                  {result.room}
                </button>
                <time dateTime={message.postedAt}>
                  {when(message.postedAt)}
                </time>
              </div>
              <p className={`prompt-body ${open ? 'is-open' : ''}`}>
                {message.body}
              </p>
              {long ? (
                <button
                  type="button"
                  className="link-button prompt-more"
                  aria-expanded={open}
                  onClick={() => setExpanded(open ? undefined : message.id)}
                >
                  {open ? 'Show less' : 'Show all'}
                </button>
              ) : null}
              {result.task ? (
                <p className={`prompt-task state-${result.task.state}`}>
                  <strong>{taskStateLabel(result.task.state)}</strong>
                  {result.task.changed
                    ? ` · ${result.task.changed} file${result.task.changed === 1 ? '' : 's'} changed`
                    : ''}
                  {result.task.checksPassed || result.task.checksFailed
                    ? ` · checks ${result.task.checksPassed} passed${result.task.checksFailed ? `, ${result.task.checksFailed} failed` : ''}`
                    : ''}
                  {result.task.used ? ` · ${result.task.used}` : ''}
                </p>
              ) : null}
              {result.plan ? (
                <p className="prompt-task">
                  <strong>Plan v{result.plan.version}</strong> ·{' '}
                  {result.plan.tasks} task{result.plan.tasks === 1 ? '' : 's'} ·{' '}
                  {result.plan.status}
                </p>
              ) : null}
              {reply ? (
                <p className="prompt-reply">
                  <span>{reply.authorName}:</span> {reply.excerpt}
                </p>
              ) : (
                <p className="prompt-reply muted">No answer yet.</p>
              )}
              <div className="prompt-actions">
                <button
                  type="button"
                  className="secondary-action small"
                  onClick={() => onReuse(result.roomId, message.body)}
                >
                  Reuse
                </button>
                {onRepeat ? (
                  <button
                    type="button"
                    className="secondary-action small"
                    onClick={() => onRepeat(result.roomId, message.body)}
                  >
                    Repeat…
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
      {older !== undefined ? (
        <button
          type="button"
          className="secondary-action small prompts-older"
          onClick={loadOlder}
        >
          Show older prompts
        </button>
      ) : null}
    </div>
  );
}
