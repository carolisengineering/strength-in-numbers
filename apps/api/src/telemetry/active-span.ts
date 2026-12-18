import { trace, TraceFlags } from "@opentelemetry/api";

/**
 * Spec 13.0 AC9 (D16), Spec 13.1 §5.2: the active span's ids, only when it is sampled (an unsampled id would point at
 * nothing). The log mixin and the error tracker's capture read the same ids, so an event's `trace_id` is its log line's.
 */
export function activeSpanIds(): { trace_id: string; span_id: string } | undefined {
  const ctx = trace.getActiveSpan()?.spanContext();
  if (!ctx || (ctx.traceFlags & TraceFlags.SAMPLED) === 0) return undefined;
  return { trace_id: ctx.traceId, span_id: ctx.spanId };
}
