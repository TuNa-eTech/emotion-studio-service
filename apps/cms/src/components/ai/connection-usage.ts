import type { StudioState, StudioVersion } from "@app-hub/contracts";

function entries(version: StudioVersion | null) {
  if (!version || version.settings.scope === "trial") return [];
  const { enabled, models } = version.settings.value;
  return models.map((model, index) => ({ index, model, enabled, version: version.revision }));
}

/** Mỗi hàng đã công bố vẫn được liệt kê khi bản nháp chuyển sang khóa khác hoặc xóa model. */
export function connectionUsage(state: typeof StudioState._output | undefined, id: string) {
  if (!state) return [];
  const saved = entries(state.published);
  const draft = entries(state.draft);
  const positions = new Map<string, number[]>();
  for (const item of draft) {
    const key = JSON.stringify([item.enabled, item.model]);
    const indexes = positions.get(key) ?? [];
    indexes.push(item.index);
    positions.set(key, indexes);
  }
  const unchanged = new Set<number>();
  const published = saved.map((s) => {
    const target = state.draft ? positions.get(JSON.stringify([s.enabled, s.model]))?.shift() : s.index;
    if (target !== undefined) unchanged.add(target);
    return { ...s, published: true, target };
  });
  return [
    ...published,
    ...draft.filter((d) => !unchanged.has(d.index)).map((d) => ({ ...d, published: false, target: d.index })),
  ].filter((entry) => entry.model.providerAccountId === id);
}
