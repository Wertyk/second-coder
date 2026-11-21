import { Component, useEffect, useRef, type ReactNode } from "react";
import { useRouteError } from "react-router";
import { Button } from "./ui/button";

function chunkLoadFailed(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const message = error.message.toLowerCase();
  return error.name === "ChunkLoadError" || [
    "failed to fetch dynamically imported module", "importing a module script failed",
    "error loading dynamically imported module", "unable to preload css",
  ].some(marker => message.includes(marker));
}

function RecoveryPage({ loadFailed }: { loadFailed: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return <main className="workspace-content border-b border-border bg-card">
    <div role="alert" className="space-y-3">
      <h1 ref={heading} tabIndex={-1} className="font-display text-2xl font-semibold">{loadFailed ? "Page unavailable" : "Something went wrong"}</h1>
      <p>{loadFailed ? "This part of the app could not be loaded. Check your connection and try again."
        : "Reload this page or return to Data and try again."}</p>
    </div>
    <div className="mt-4 flex flex-wrap gap-2">
      <Button onClick={() => window.location.reload()}>Reload</Button>
      <Button asChild variant="outline"><a href={`${import.meta.env.BASE_URL}data`}>Go to Data</a></Button>
    </div>
  </main>;
}

export function RouteRecovery() {
  return <RecoveryPage loadFailed={chunkLoadFailed(useRouteError())} />;
}

export class WorkspaceErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean; loadFailed: boolean }> {
  state = { failed: false, loadFailed: false };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, loadFailed: chunkLoadFailed(error) };
  }

  render() {
    return this.state.failed ? <RecoveryPage loadFailed={this.state.loadFailed} /> : this.props.children;
  }
}
