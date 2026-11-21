import { Link } from "react-router";
import { useWorkspaceState } from "../state/workspace";
import { Button } from "./ui/button";

export function StartProject() {
  return <div className="space-y-3">
    <p>Import a CSV or load the fictional demo to create a project.</p>
    <Button asChild><Link to="/data">Go to Data</Link></Button>
  </div>;
}

export function NanoSetupLink() {
  const open = useWorkspaceState(state => state.setNanoSetupOpen);
  return <a className="font-medium underline" href="#nano-setup" onClick={event => {
    event.preventDefault();
    open(true);
    document.getElementById("nano-setup")?.focus();
  }}>Set up Nano</a>;
}
