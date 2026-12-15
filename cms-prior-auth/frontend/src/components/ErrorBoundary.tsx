import { Component, type ErrorInfo, type ReactNode } from 'react';

export class ErrorBoundary extends Component<{ children: ReactNode; label?: string }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error('UI error boundary:', error.message, info.componentStack?.split('\n')[1]); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="state error" role="alert">
        <h3>{this.props.label ?? 'This section failed to render'}</h3>
        <p className="muted">An unexpected interface error occurred. Your data was not changed.</p>
        <button className="btn" onClick={() => this.setState({ error: null })}>Try again</button>
      </div>
    );
  }
}
