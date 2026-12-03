// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * A render error in one part of the editor must never unmount the whole app
 * (audit BUG-15: one malformed link in a PDF used to blank the page and lose
 * unsaved work). The document itself lives in the engine and the plugin store —
 * OUTSIDE the React tree this guards — so "Reload view" simply remounts the
 * broken part; the open document, its annotations and form values are kept.
 *
 * `variant="view"` wraps the whole viewer; `variant="panel"` one side panel
 * (the rest of the editor keeps working).
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Icon } from './icons';

interface Props {
  variant?: 'view' | 'panel';
  /** What broke, for the message ("The comments panel"). */
  label?: string;
  /** Changing this resets a caught error (e.g. the panel switched). */
  resetKey?: unknown;
  children: ReactNode;
}
interface State {
  error: Error | null;
  /** Bumped on "Reload" so the children remount from scratch. */
  generation: number;
  resetKey: unknown;
}

export class EditorErrorBoundary extends Component<Props, State> {
  state: State = { error: null, generation: 0, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (props.resetKey !== state.resetKey) return { resetKey: props.resetKey, error: null };
    return null;
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[casual-pdf] ${this.props.label ?? 'The viewer'} crashed`, error, info.componentStack);
  }

  private reload = () => this.setState((s) => ({ error: null, generation: s.generation + 1 }));

  render() {
    const { error, generation } = this.state;
    if (!error) return <ErrorBoundaryGeneration key={generation}>{this.props.children}</ErrorBoundaryGeneration>;
    const panel = this.props.variant === 'panel';
    return (
      <div className={panel ? 'cpdf__crash cpdf__crash--panel' : 'cpdf__status cpdf__crash'} role="alert" data-testid={panel ? 'panel-crash' : 'viewer-crash'}>
        <Icon name="warning" size={panel ? 24 : 40} />
        <span className="cpdf__status-title">Something went wrong</span>
        <span className="cpdf__status-sub">
          {panel ? `${this.props.label ?? 'This panel'} hit a problem. ` : ''}Your document is safe — nothing was lost.
        </span>
        <button type="button" className="cpdf__btn cpdf__btn--primary" onClick={this.reload}>
          {panel ? 'Reload panel' : 'Reload view'}
        </button>
      </div>
    );
  }
}

/** Keyed wrapper so "Reload" remounts the subtree. */
function ErrorBoundaryGeneration({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
