import { Component, type ReactNode, type ErrorInfo } from "react";

interface Props { children: ReactNode; fallback?: ReactNode }
interface State { error: Error | null }

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };
  static getDerivedStateFromError(error: Error): State { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[ErrorBoundary]", error, info.componentStack);
  }
  render() {
    if (this.state.error) {
      return this.props.fallback ?? (
        <div style={{ padding: "40px", textAlign: "center", fontFamily: "system-ui, sans-serif", color: "#e5e5e5", background: "#0a0a0c", minHeight: "100vh", display: "grid", placeItems: "center" }}>
          <div>
            <h1 style={{ fontSize: "24px", marginBottom: "12px" }}>Something went wrong</h1>
            <p style={{ color: "#888", marginBottom: "20px" }}>{this.state.error.message}</p>
            <button onClick={() => { this.setState({ error: null }); window.location.hash = "#/"; window.location.reload(); }}
              style={{ padding: "10px 24px", borderRadius: "8px", border: "1px solid #333", background: "#1a1a1e", color: "#e5e5e5", cursor: "pointer", fontSize: "14px" }}>
              Reload app
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
