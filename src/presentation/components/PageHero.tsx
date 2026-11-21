import type { ReactNode } from "react";

export function PageHero({ step, name, title = name, tagline, lead, children }: {
  step: number; name: string; title?: string; tagline: string; lead: string; children?: ReactNode;
}) {
  return <div className="page-heading">
    <div className="min-w-0">
      <p className="step-eyebrow">STEP {step} OF 7 · {name.toUpperCase()}</p>
      <h1>{title}</h1>
      <p className="page-tagline">{tagline}</p>
      <p className="page-lead">{lead}</p>
    </div>
    {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
  </div>;
}
