/** Independent source items reused for cross-format and sort assertions. */
import type { PmItem } from "../../index.ts";

/** Create fresh items with open/closed state, due dates, priorities and tags. */
export function roundTripItems(): PmItem[] {
  return [
    { id: "pm-1", title: "Task A", status: "open", priority: 0, tags: ["proj"], deadline: "2026-07-01T00:00:00.000Z" },
    { id: "pm-2", title: "Task B", status: "closed", priority: 2, tags: [] },
  ];
}

/** Create fresh items with distinct orderings by name, priority and due date. */
export function sortingItems(): PmItem[] {
  return [
    { id: "pm-1", title: "Banana", status: "open", priority: 2, deadline: "2026-05-01" },
    { id: "pm-2", title: "apple", status: "open", priority: 0, deadline: "2026-07-01" },
    { id: "pm-3", title: "Cherry", status: "open", deadline: "2026-06-01" },
  ];
}
