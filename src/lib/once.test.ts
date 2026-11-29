import { expect, test } from "vitest";
import { oneAtATime } from "./once";

test("a second call while the first is still running does nothing; a later one runs", async () => {
  const busy: boolean[] = [];
  const once = oneAtATime((b) => busy.push(b));
  let runs = 0;
  let finish = () => {};
  const first = once(() => { runs++; return new Promise<void>((r) => { finish = r; }); });
  await once(() => { runs++; });
  expect(runs).toBe(1);
  finish();
  await first;
  await once(() => { runs++; });
  expect(runs).toBe(2);
  expect(busy).toEqual([true, false, true, false]);
});

test("a save that throws lets the next one run", async () => {
  const once = oneAtATime();
  await expect(once(() => { throw new Error("refused"); })).rejects.toThrow("refused");
  let ran = false;
  await once(() => { ran = true; });
  expect(ran).toBe(true);
});
