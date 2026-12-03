type RecordValue = Record<string, any>;

export interface NestedActivity {
  id: string;
  name: string;
  parentToolCallId?: string;
  args?: unknown;
  result?: unknown;
  running: boolean;
  error?: boolean;
  startedAt: number;
}

// Native nested calls belong to the model-issued parent, not the transcript footer.
// Persisted records contain status/arguments, not the complete tool output.
export function nestedToolActivities(
  parentId: string,
  live: Record<string, NestedActivity>,
  results: ReadonlyMap<string, RecordValue>,
): NestedActivity[] {
  return createNestedToolLookup(live, results)(parentId);
}

export function createNestedToolLookup(live: Record<string, NestedActivity>, results: ReadonlyMap<string, RecordValue>) {
  const liveById = new Map<string, NestedActivity>();
  const liveByParent = new Map<string, NestedActivity[]>();
  for (const tool of Object.values(live)) {
    liveById.set(tool.id, tool);
    if (!tool.parentToolCallId) continue;
    const siblings = liveByParent.get(tool.parentToolCallId);
    if (siblings) siblings.push(tool);
    else liveByParent.set(tool.parentToolCallId, [tool]);
  }
  const cache = new Map<string, NestedActivity[]>();
  return (parentId: string): NestedActivity[] => {
    const cached = cache.get(parentId);
    if (cached) return cached;
    const collected: NestedActivity[] = [];
    const visited = new Set([parentId]);
    const visit = (id: string) => {
      const record = results.get(id)?.nestedCalls;
      const saved = Array.isArray(record) ? record : record?.calls;
      const children = new Map<string, NestedActivity>();
      if (Array.isArray(saved)) {
        for (const call of saved) {
          if (typeof call?.id !== "string" || typeof call.name !== "string") continue;
          children.set(call.id, {
            id: call.id, name: call.name, parentToolCallId: id,
            args: call.arguments, running: false, error: call.status === "error", startedAt: 0,
            ...(call.error ? { result: { content: [{ type: "text", text: call.error }], isError: true } } : {}),
            ...liveById.get(call.id),
          });
        }
      }
      for (const tool of liveByParent.get(id) ?? []) children.set(tool.id, { ...children.get(tool.id), ...tool });
      for (const child of children.values()) {
        if (visited.has(child.id)) continue;
        visited.add(child.id);
        collected.push(child);
        visit(child.id);
      }
    };
    visit(parentId);
    cache.set(parentId, collected);
    return collected;
  };
}
