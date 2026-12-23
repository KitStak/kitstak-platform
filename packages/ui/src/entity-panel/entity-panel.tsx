'use client';
/**
 * The universal entity panel (UX-09, T-25, brief section 11): one side panel for a customer, product, employee,
 * facility, vendor or project, opened from any app, with a tab for each section the server resolved for this
 * person. A view only section says so and offers no action. A section that could not be read says so and the
 * others still show.
 *
 * `EntityPanel` is the panel. `EntityPanelLink` is the name that opens it, wherever a record's name appears.
 */
import * as React from 'react';
// The component imports the stylesheet itself: the package is side effect free apart from CSS.
import './entity-panel.css';
import {
  ENTITY_PANEL_APP_LABEL,
  PANEL_EMPTY,
  PANEL_FAILED,
  PANEL_LOADING,
  READ_ONLY_LABEL,
  SECTION_EMPTY,
  SECTION_FAILED,
  activeSection,
  factValue,
  nextTab,
  safeHref,
  shownActions,
  subjectLine,
  type EntityPanelSection,
  type EntityPanelSubject,
} from './model';

export type EntityPanelState = 'loading' | 'ready' | 'failed';

export interface EntityPanelProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly subject: EntityPanelSubject;
  readonly state: EntityPanelState;
  readonly sections: readonly EntityPanelSection[];
  /** Where an action leads. An action with no address is not offered. */
  readonly actionHref?: (sectionId: string, actionId: string) => string | undefined;
  readonly 'data-testid'?: string;
}

function Section({
  section,
  actionHref,
}: {
  readonly section: EntityPanelSection;
  readonly actionHref: EntityPanelProps['actionHref'];
}) {
  const content = section.content;
  const contentHref = safeHref(content?.href);
  const actions = shownActions(section, actionHref);
  const empty = content && content.facts.length === 0 && !content.rows?.length;
  return (
    <>
      <div className="ks-entity-section-head">
        <span className="ks-entity-source">{ENTITY_PANEL_APP_LABEL[section.app]}</span>
        {section.access === 'read_only' ? (
          <span className="ks-entity-readonly" data-testid="entity-panel-read-only">
            {READ_ONLY_LABEL}
          </span>
        ) : null}
        {contentHref ? (
          <a className="ks-entity-open" href={contentHref}>
            Open in {ENTITY_PANEL_APP_LABEL[section.app]}
          </a>
        ) : null}
      </div>
      {!content ? (
        <p className="ks-entity-note" role="status">
          {SECTION_FAILED}
        </p>
      ) : empty ? (
        <p className="ks-entity-note">{SECTION_EMPTY}</p>
      ) : (
        <>
          {content.facts.length ? (
            <dl className="ks-entity-facts">
              {content.facts.map((fact) => (
                <div key={fact.label} className="ks-entity-fact">
                  <dt>{fact.label}</dt>
                  <dd>
                    {safeHref(fact.href) ? (
                      <a href={safeHref(fact.href)}>{factValue(fact.value)}</a>
                    ) : (
                      factValue(fact.value)
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
          {content.rows?.length ? (
            <ul className="ks-entity-rows">
              {content.rows.map((row) => {
                const body = (
                  <>
                    <span className="ks-entity-row-title">{row.title}</span>
                    {row.detail ? <span className="ks-entity-row-detail">{row.detail}</span> : null}
                  </>
                );
                return (
                  <li key={row.id}>
                    {safeHref(row.href) ? (
                      <a className="ks-entity-row" href={safeHref(row.href)}>
                        {body}
                      </a>
                    ) : (
                      <span className="ks-entity-row">{body}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </>
      )}
      {actions.length ? (
        <div className="ks-entity-actions">
          {actions.map((action) => (
            <a key={action.id} className="ks-entity-action" href={action.href}>
              {action.label}
            </a>
          ))}
        </div>
      ) : null}
    </>
  );
}

export function EntityPanel({
  open,
  onClose,
  subject,
  state,
  sections,
  actionHref,
  ...rest
}: EntityPanelProps) {
  const dialogRef = React.useRef<HTMLDialogElement | null>(null);
  const tabRefs = React.useRef(new Map<string, HTMLButtonElement>());
  const [picked, setPicked] = React.useState<string | null>(null);
  const baseId = React.useId();
  const titleId = baseId + 'title';
  const active = activeSection(sections, picked);
  const line = subjectLine(subject);

  React.useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  function onTabKey(event: React.KeyboardEvent, index: number) {
    const next = nextTab(sections.length, index, event.key);
    const target = sections[next];
    if (next === index || !target) return;
    event.preventDefault();
    setPicked(target.id);
    tabRefs.current.get(target.id)?.focus();
  }

  return (
    <dialog
      ref={dialogRef}
      className="ks-entity-panel"
      aria-labelledby={titleId}
      data-testid={rest['data-testid'] ?? 'entity-panel'}
      // Escape closes the dialog natively and fires `close` once. A close the host asked for (open is already
      // false) is not reported back.
      onClose={() => {
        if (open) onClose();
      }}
      // A click on the backdrop lands on the dialog element itself.
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {open ? (
        <div className="ks-entity-sheet">
          <header className="ks-entity-head">
            <div className="ks-entity-titles">
              <h2 id={titleId} className="ks-entity-name">
                {subject.name}
              </h2>
              {line ? <p className="ks-entity-line">{line}</p> : null}
            </div>
            <button type="button" className="ks-entity-close" onClick={onClose} aria-label="Close">
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                <path
                  d="M4 4l8 8M12 4l-8 8"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </header>
          {state === 'loading' ? (
            <p className="ks-entity-note ks-entity-pad" role="status" aria-busy="true">
              {PANEL_LOADING}
            </p>
          ) : state === 'failed' ? (
            <p className="ks-entity-note ks-entity-pad" role="alert">
              {PANEL_FAILED}
            </p>
          ) : !active ? (
            <p className="ks-entity-note ks-entity-pad">{PANEL_EMPTY}</p>
          ) : (
            <>
              <div className="ks-entity-tabs" role="tablist" aria-label={subject.name}>
                {sections.map((section, index) => (
                  <button
                    key={section.id}
                    ref={(node) => {
                      if (node) tabRefs.current.set(section.id, node);
                      else tabRefs.current.delete(section.id);
                    }}
                    type="button"
                    role="tab"
                    id={baseId + 'tab' + section.id}
                    aria-selected={section.id === active.id}
                    aria-controls={baseId + 'body'}
                    tabIndex={section.id === active.id ? 0 : -1}
                    className="ks-entity-tab"
                    data-section={section.id}
                    onClick={() => setPicked(section.id)}
                    onKeyDown={(event) => onTabKey(event, index)}
                  >
                    {section.title}
                  </button>
                ))}
              </div>
              <div
                className="ks-entity-body"
                role="tabpanel"
                id={baseId + 'body'}
                aria-labelledby={baseId + 'tab' + active.id}
                data-section={active.id}
                tabIndex={0}
              >
                <Section section={active} actionHref={actionHref} />
              </div>
            </>
          )}
        </div>
      ) : null}
    </dialog>
  );
}

export interface EntityPanelLinkProps {
  readonly subject: EntityPanelSubject;
  /** Asks the host's server for the sections this person gets. Runs each time the panel opens. */
  readonly load: () => Promise<readonly EntityPanelSection[]>;
  readonly actionHref?: EntityPanelProps['actionHref'];
  /** The words of the link. The record's name when left out. */
  readonly children?: React.ReactNode;
  readonly className?: string;
  readonly 'data-testid'?: string;
}

/** The latest request wins, and a panel closed while loading shows nothing stale when opened again. */
export function useEntityPanel(load: EntityPanelLinkProps['load']) {
  const [open, setOpen] = React.useState(false);
  const [state, setState] = React.useState<EntityPanelState>('loading');
  const [sections, setSections] = React.useState<readonly EntityPanelSection[]>([]);
  const request = React.useRef(0);
  const show = React.useCallback(() => {
    const id = ++request.current;
    setOpen(true);
    setState('loading');
    setSections([]);
    load().then(
      (loaded) => {
        if (request.current !== id) return;
        setSections(loaded);
        setState('ready');
      },
      () => {
        if (request.current === id) setState('failed');
      },
    );
  }, [load]);
  const close = React.useCallback(() => {
    request.current++;
    setOpen(false);
  }, []);
  return { open, state, sections, show, close };
}

export function EntityPanelLink({
  subject,
  load,
  actionHref,
  children,
  className,
  ...rest
}: EntityPanelLinkProps) {
  const panel = useEntityPanel(load);
  return (
    <>
      <button
        type="button"
        className={className ? 'ks-entity-link ' + className : 'ks-entity-link'}
        aria-haspopup="dialog"
        onClick={panel.show}
        data-testid={rest['data-testid']}
      >
        {children ?? subject.name}
      </button>
      <EntityPanel
        open={panel.open}
        onClose={panel.close}
        subject={subject}
        state={panel.state}
        sections={panel.sections}
        actionHref={actionHref}
      />
    </>
  );
}
