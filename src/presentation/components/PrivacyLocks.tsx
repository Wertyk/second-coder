import { CircleCheck, Cpu, LockKeyhole, ShieldCheck } from "lucide-react";
import { Card, CardContent, CardHeader } from "./ui/card";

const locks = [
  { title: "On-device guard", icon: Cpu,
    detail: <>Imported answers take the guarded <code>ONLY_ON_DEVICE</code> route. The English text Prompt API must report that the model is available before the request runs.</> },
  { title: "Invalid cloud sink", icon: LockKeyhole,
    detail: <>The guarded Firebase AI Logic model uses <code>https://on-device-only.invalid</code> as its cloud base URL, so an SDK fallback cannot reach a cloud model through that route.</> },
  { title: "Cloud tripwire", icon: ShieldCheck,
    detail: <>Before a cloud-capable call dispatches, a verbatim-span check scans the prompt, system prompt and response-schema strings for imported text. Firestore applies the same matcher to outgoing strings. An audit release covers only the exact approved payload.</> },
];

export function PrivacyLocks() {
  return <Card>
    <CardHeader>
      <h2 className="font-display text-xl font-semibold">Three locks on every real row</h2>
      <p className="text-sm text-muted-foreground">These controls cover real-data coding. A cloud audit requires a separate, explicit release for the exact sample.</p>
    </CardHeader>
    <CardContent className="grid gap-3">
      <ol className="grid gap-3 md:grid-cols-3">
        {locks.map(({ title, detail, icon: Icon }, index) => <li key={title} className="rounded-xl border border-border bg-surface p-4">
          <h3 className="flex items-center gap-2 font-display font-semibold">
            <Icon className="shrink-0 text-device" size={19} aria-hidden /> {index + 1}. {title}
          </h3>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{detail}</p>
        </li>)}
      </ol>
      <p className="device-panel flex items-start gap-2 rounded-xl border p-3 text-sm">
        <CircleCheck size={18} className="shrink-0" aria-hidden />
        <span><strong>After each guarded call</strong> the app verifies the SDK reported <code>on_device</code> and rejects other or unknown sources.</span>
      </p>
    </CardContent>
  </Card>;
}
