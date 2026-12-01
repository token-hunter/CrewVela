import type { AgentRuntimeKind } from "../types";
import { RUNTIME_LABELS, RUNTIME_LOGOS } from "../runtimeLogos";

export function AgentAvatar({ runtimeKind, className, decorative = false }: {
  runtimeKind: AgentRuntimeKind; className?: string; decorative?: boolean;
}) {
  const label = RUNTIME_LABELS[runtimeKind] ?? RUNTIME_LABELS.unsupported;
  return <img className={className} src={RUNTIME_LOGOS[runtimeKind] ?? RUNTIME_LOGOS.unsupported} data-runtime={runtimeKind}
    alt={decorative ? "" : label} aria-hidden={decorative || undefined} title={label} />;
}
