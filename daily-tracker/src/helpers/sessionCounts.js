export function countSessions(items, kind) {
  let count = 0;
  let incomplete = false;
  for (const item of items) {
    if (item.source === "v2") {
      count += item.data.sessions.length;
      continue;
    }
    const field = kind === "plan" ? "planned" : "done";
    for (const sport of ["gym", "ride"]) {
      const state = item.data?.[sport]?.[field];
      if (state === true) count += 1;
      else if (state !== false) incomplete = true;
    }
  }
  return { count, incomplete };
}

export function sessionCountText(result) {
  return `${result.incomplete ? "Mindestens " : ""}${result.count}`;
}
