import { lazy, StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Link, Navigate, RouterProvider, type RouteObject } from "react-router";
import { RouteRecovery, WorkspaceErrorBoundary } from "../presentation/components/WorkspaceRecovery";
import { Workspace } from "../presentation/routes/Workspace";
import { ServicesProvider } from "../presentation/viewmodels/context";
import { appServices, cloudWait, preflightSync } from "./container";
import "../presentation/workspace.css";

const DataPage = lazy(() => import("../presentation/routes/DataPage").then(({ DataPage }) => ({ default: DataPage })));
const CodebookPage = lazy(() => import("../presentation/routes/CodebookPage").then(({ CodebookPage }) => ({ default: CodebookPage })));
const PreflightPage = lazy(() => import("../presentation/routes/PreflightPage").then(({ PreflightPage }) => ({ default: PreflightPage })));
const CodingPage = lazy(() => import("../presentation/routes/CodingPage").then(({ CodingPage }) => ({ default: CodingPage })));
const ReliabilityPage = lazy(() => import("../presentation/routes/ReliabilityPage").then(({ ReliabilityPage }) => ({ default: ReliabilityPage })));
const LedgerPage = lazy(() => import("../presentation/routes/LedgerPage").then(({ LedgerPage }) => ({ default: LedgerPage })));
const ExportPage = lazy(() => import("../presentation/routes/ExportPage").then(({ ExportPage }) => ({ default: ExportPage })));

function WorkspaceRoute() {
  useEffect(() => appServices.runtime.start(), []);
  useEffect(() => preflightSync.start(), []);
  useEffect(() => cloudWait.start(), []);
  return <Workspace />;
}

const routes: RouteObject[] = [{
  path: "/",
  Component: WorkspaceRoute,
  ErrorBoundary: RouteRecovery,
  children: [
    { index: true, element: <Navigate replace to="/data" /> },
    { path: "data", Component: DataPage },
    { path: "codebook", Component: CodebookPage },
    { path: "pre-flight", Component: PreflightPage },
    { path: "preflight", element: <Navigate to="/pre-flight" replace /> },
    { path: "coding", Component: CodingPage },
    { path: "reliability", Component: ReliabilityPage },
    { path: "ledger", Component: LedgerPage },
    { path: "export", Component: ExportPage },
    { path: "*", element: <div className="page-heading"><div><h1>Page not found</h1><Link to="/data">Go to Data</Link></div></div> },
  ],
}];

if (import.meta.env.DEV) {
  const loadDevRouter = () => import("../dev/router");
  routes.push(
    { path: "/spike", ErrorBoundary: RouteRecovery, lazy: async () => ({ Component: (await loadDevRouter()).SpikePage }) },
    { path: "/dev/generate-demo", ErrorBoundary: RouteRecovery, lazy: async () => ({ Component: (await loadDevRouter()).GenerateDemoPage }) },
  );
}

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  const registerShell = () => {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}coding-offline.js`).catch(() => {
      // A browser that disallows service workers can still code within a loaded page.
    });
  };
  if (document.readyState === "complete") requestAnimationFrame(registerShell);
  else window.addEventListener("load", registerShell, { once: true });
}

const router = createBrowserRouter(routes);
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <WorkspaceErrorBoundary>
      <ServicesProvider value={appServices}><RouterProvider router={router} /></ServicesProvider>
    </WorkspaceErrorBoundary>
  </StrictMode>,
);
