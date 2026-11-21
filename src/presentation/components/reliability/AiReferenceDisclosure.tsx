export function AiReferenceDisclosure() {
  return <div className="synthetic-panel space-y-1 rounded-xl border p-3 text-sm">
    <p className="font-semibold">Reference labels: AI-generated, accepted by the author — not independent human gold</p>
    <p className="text-synthetic-foreground">κ here measures agreement between two models. For publication, label a gold sample yourself.</p>
  </div>;
}
