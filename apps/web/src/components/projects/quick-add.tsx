'use client';

import { useRef, useState } from 'react';
import { todayIso } from '@/generated/projects/dates';
import type { QuickAddToken } from '@/generated/projects/nl-parse';
import { DEMO_PEOPLE, DEMO_PROJECTS, EXAMPLES, demoTask, tokenKindLabel } from './quick-add-demo';
import styles from './quick-add.module.css';

/**
 * The Projects "New task" box, running the app's own parser: type a task as one line and the
 * date, priority, person and label light up in the line and show as chips, as they do in the app.
 */
export function QuickAdd() {
  const [text, setText] = useState(EXAMPLES[0]!);
  // The visitor's "today" (the static HTML carries the build date; only the date text differs).
  const [today] = useState(() => todayIso());
  const backdropRef = useRef<HTMLDivElement>(null);

  const task = demoTask(text, today);
  const people = DEMO_PEOPLE.map((p) => `@${p.name.split(' ')[0]!.toLowerCase()}`).join(' ');
  const projects = DEMO_PROJECTS.map((p) => `+${p.key}`).join(' ');
  const hasChips = task.parse.tokens.length > 0 || task.links.length > 0;

  return (
    <div className={styles.dialog}>
      <p className={styles.title}>New task</p>
      <p className={styles.sub}>Dates, priority, people and labels are picked out as you type.</p>

      <div className={styles.field}>
        <div ref={backdropRef} className={styles.backdrop} aria-hidden>
          <Highlighted text={text} tokens={task.parse.tokens} />
        </div>
        <input
          id="quick-add"
          className={styles.input}
          type="text"
          value={text}
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
          aria-label="Type a task as one line"
          onChange={(event) => setText(event.target.value)}
          onScroll={(event) => {
            if (backdropRef.current) backdropRef.current.scrollLeft = event.currentTarget.scrollLeft;
          }}
        />
      </div>

      <div className={styles.understood} aria-live="polite">
        <span className={styles.understoodLabel}>We understood:</span>
        {hasChips ? (
          <ul className={styles.chips}>
            {task.parse.tokens.map((token) => (
              <li
                key={token.id}
                className={styles.chip}
                data-kind={token.kind}
                data-unresolved={token.unresolved || undefined}
              >
                <span suppressHydrationWarning>
                  {tokenKindLabel(token)}: {token.unresolved ? `${token.display} (not found)` : token.display}
                </span>
              </li>
            ))}
            {task.links.map((link) => (
              <li key={link.code} className={styles.chip} data-kind="link">
                {link.label}: {link.code}
              </li>
            ))}
          </ul>
        ) : (
          <span className={styles.none}>nothing yet, so the whole line is the task name.</span>
        )}
      </div>
      <p className={styles.taskName}>
        Task name: <strong>{task.title || 'Untitled task'}</strong>{' '}
        <span className={styles.key}>{task.key}</span>
      </p>

      <div className={styles.foot}>
        <span className={styles.try}>Try one:</span>
        {EXAMPLES.map((example, i) => (
          <button
            key={example}
            type="button"
            className={styles.example}
            aria-label={`Example ${i + 1}: ${example}`}
            aria-pressed={text === example}
            onClick={() => setText(example)}
          >
            Example {i + 1}
          </button>
        ))}
        <span className={styles.directory}>
          Sample workspace: {people} {projects}
        </span>
      </div>
    </div>
  );
}

/** The typed line with each recognised token coloured by kind, drawn behind the transparent input text. */
function Highlighted({ text, tokens }: { readonly text: string; readonly tokens: readonly QuickAddToken[] }) {
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const token of [...tokens].sort((a, b) => a.start - b.start)) {
    if (token.start < at || token.unresolved) continue;
    if (token.start > at) parts.push(text.slice(at, token.start));
    parts.push(
      <mark key={token.id} className={styles.mark} data-kind={token.kind}>
        {text.slice(token.start, token.end)}
      </mark>,
    );
    at = token.end;
  }
  parts.push(text.slice(at));
  // A trailing space keeps the backdrop's width in step with the input's caret position.
  return <>{parts} </>;
}
