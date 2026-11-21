import { ShieldCheck } from "lucide-react";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardHeader } from "./ui/card";

const routes = [
  { kind: "REAL", tone: "device", device: "Guarded Nano coding", cloud: "Blocked for coding and pre-flight" },
  { kind: "DEMO", tone: "synthetic", device: "Fictional response coding", cloud: "Fictional stand-in coding when allowed" },
  { kind: "CODEBOOK + SYNTHETIC", tone: "synthetic", device: "Codebook instructions and synthetic stress-test coding",
    cloud: "Teacher receives codebook and synthetic training material. The stand-in can code synthetic stress answers." },
  { kind: "Consented audit", tone: "cloud", device: "Exact-text preview and audit results are kept locally", cloud: "Approved sample only, after explicit consent" },
] as const;

export function RoutingMatrix() {
  return <Card>
    <CardHeader>
      <h2 className="flex items-center gap-2 font-display text-xl font-semibold"><ShieldCheck size={20} className="text-device" aria-hidden /> Where each kind of text may go</h2>
    </CardHeader>
    <CardContent>
      <div className="table-wrap" role="region" aria-label="Text routing matrix" tabIndex={0}>
        <table className="data-table" aria-label="Where each kind of text may go">
          <thead><tr><th scope="col">Data class</th><th scope="col">Nano / this device</th><th scope="col">Cloud</th></tr></thead>
          <tbody>{routes.map(({ kind, tone, device, cloud }) => <tr key={kind}>
            <th scope="row"><Badge variant={tone} className="font-mono">{kind}</Badge></th>
            <td className="min-w-35 text-device">{device}</td>
            <td className={kind === "REAL" ? "min-w-40 text-danger" : "min-w-40 text-cloud-foreground"}>{cloud}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </CardContent>
  </Card>;
}
