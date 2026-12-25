export function validateTimelinePage(result, kind, offset, limit) {
  const page = result?.pagination;
  const v2Version = kind === "actual" ? "DAILY_ACTUALS v2" : "DAY_PLAN v2";
  if (result?.kind !== kind || !Array.isArray(result.items) ||
      !page || page.offset !== offset || page.limit !== limit ||
      !Number.isSafeInteger(page.total) || page.total < 0 ||
      result.items.length > limit || (result.items.length > 0 && offset + result.items.length > page.total) ||
      page.hasMore !== (offset + result.items.length < page.total) ||
      typeof page.hasMore !== "boolean" ||
      (page.hasMore ? page.nextOffset !== offset + result.items.length || !result.items.length : page.nextOffset !== null) ||
      result.items.some((item) => !item || typeof item.date !== "string" ||
        !["legacy", "v2"].includes(item.source) || !item.data ||
        (item.source === "legacy" && kind === "actual" &&
          (!Number.isSafeInteger(item.legacy_id) || typeof item.revision !== "string")) ||
        (item.source === "legacy" && kind === "plan" &&
          (item.legacy_id !== null || !Number.isSafeInteger(item.revision) || item.revision < 1)) ||
        (item.source === "v2" && (item.data.version !== v2Version ||
          item.legacy_id !== null || !Number.isSafeInteger(item.revision) || item.revision < 1 ||
          item.data.date !== item.date || !Array.isArray(item.data.sessions) ||
          item.data.sessions.some((session) => !session || typeof session.session_id !== "string" ||
            typeof session.sport !== "string" ||
            !Array.isArray(kind === "actual" ? session.sets : session.exercises) ||
            (kind === "actual" ? session.sets.some((set) => !set || typeof set.set_id !== "string")
              : session.exercises.some((exercise) => !exercise || !Array.isArray(exercise.sets) ||
                exercise.sets.some((set) => !set || typeof set !== "object")))))))) {
    throw new Error("Ungültige Verlaufsdaten.");
  }
  return result;
}

export async function loadTimelineRange(getJson, kind, from, to) {
  const items = [];
  let offset = 0;
  for (;;) {
    const query = new URLSearchParams({ kind });
    if (from != null) query.set("from", from);
    if (to != null) query.set("to", to);
    query.set("limit", "100");
    query.set("offset", String(offset));
    const page = validateTimelinePage(await getJson(`/v2/sessions/timeline?${query}`), kind, offset, 100);
    items.push(...page.items);
    if (!page.pagination.hasMore) return items;
    offset = page.pagination.nextOffset;
  }
}
