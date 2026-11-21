import { Cloud, Cpu } from "lucide-react";
import { Badge } from "./ui/badge";

export function InferenceBadge({ source, standIn }: { source?: "on_device" | "in_cloud"; standIn?: boolean }) {
  return <>
    {source === "on_device" && <Badge variant="device"><Cpu aria-hidden /> On-device · Nano</Badge>}
    {source === "in_cloud" && <Badge variant="cloud"><Cloud aria-hidden /> In-cloud</Badge>}
    {standIn && <Badge variant="synthetic">Cloud stand-in</Badge>}
  </>;
}
