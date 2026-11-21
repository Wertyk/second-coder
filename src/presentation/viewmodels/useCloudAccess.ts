import { useSyncExternalStore } from "react";
import { useServices } from "./context";

export function useCloudAccess() {
  const { cloudAccess, runtime } = useServices();
  return useSyncExternalStore(runtime.subscribe, cloudAccess.hasCloudAccess);
}
