export function JsonBlock({
  label,
  value,
  defaultOpen = false,
}: {
  label: string;
  value: unknown;
  defaultOpen?: boolean;
}) {
  const text = JSON.stringify(value ?? null, null, 2) ?? 'null';
  return (
    <details open={defaultOpen} className="group">
      <summary className="cursor-pointer select-none text-xs text-zinc-500 transition-colors hover:text-zinc-200">
        {label}
      </summary>
      <pre className="mt-2 max-h-80 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950/80 p-3 text-[11px] leading-relaxed text-zinc-300">
        {text}
      </pre>
    </details>
  );
}
