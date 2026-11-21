import { useEffect, useState } from "react";
import type { ReliabilityView } from "../../application/usecases/reliability";
import { useServices } from "./context";

export function useReliability(projectId: string) {
  const { reliability } = useServices();
  const [state, setState] = useState<ReliabilityView>();
  const [failed, setFailed] = useState(false);

  useEffect(() => reliability.subscribe(projectId, value => {
    setState(value);
    setFailed(false);
  }, () => setFailed(true)), [reliability, projectId]);

  return { state, failed };
}
