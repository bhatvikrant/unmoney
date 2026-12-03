import { expect, test } from "vitest";
import { byDateDesc, type Tx } from "./views";

const tx = (note: string, date: string, time: string | undefined, added: Date) => ({ note, date, time, _creationTime: added.getTime() }) as Tx;

test("a day lists its entries latest first by the time on them, not by when they were added", () => {
  const list = [
    tx("2:15", "2026-12-03", "14:15", new Date(2026, 11, 3, 16, 0)), // added last
    tx("3:42", "2026-12-03", "15:42", new Date(2026, 11, 3, 15, 50)),
    tx("3:32", "2026-12-03", "15:32", new Date(2026, 11, 3, 15, 40)),
    tx("no time, added 3:35", "2026-12-03", undefined, new Date(2026, 11, 3, 15, 35)),
    tx("yesterday", "2026-12-02", "23:59", new Date(2026, 11, 2, 23, 59)),
    tx("twin a", "2026-12-03", "09:00", new Date(2026, 11, 3, 9, 1)),
    tx("twin b", "2026-12-03", "09:00", new Date(2026, 11, 3, 9, 2)),
  ];
  expect(list.sort(byDateDesc).map((t) => t.note)).toEqual(["3:42", "no time, added 3:35", "3:32", "2:15", "twin b", "twin a", "yesterday"]);
});
