import { Component } from "react";

/** Catches crashes in the part of the page below it, so one broken panel can't blank the whole app. */
export default class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("This screen crashed:", error, info?.componentStack);
  }

  componentDidUpdate(prev) {
    // moving to another page clears the error
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="panel" role="alert" style={{ maxWidth: 560, margin: "40px auto" }}>
        <h2>Something went wrong on this page</h2>
        <p className="note top0">
          The rest of the app still works. Try again, or reload the page. If it keeps happening, the backend may be
          out of date: run <code>docker compose up --build</code>.
        </p>
        <p className="hint"><code>{String(this.state.error?.message || this.state.error)}</code></p>
        <div className="btn-row">
          <button className="dbtn primary" onClick={() => this.setState({ error: null })}>Try again</button>
          <button className="dbtn" onClick={() => window.location.reload()}>Reload</button>
        </div>
      </div>
    );
  }
}
