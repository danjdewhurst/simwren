import assert from "node:assert/strict";
import test from "node:test";
import { pottery, requestDesign } from "../examples/studio/pottery.ts";

const glaze = "#13817c";
test("local design is repeatable and only exports the profile and glaze", async () => {
  const { signal } = new AbortController();
  const design = await requestDesign(pottery, glaze, signal);
  assert.equal(design.profile.length, 15);
  assert.deepEqual(
    await requestDesign(
      {
        ...pottery,
        async generate(...args) {
          assert.deepEqual(args, [glaze, signal]);
          return { ...((await pottery.generate(...args)) as object), token: "fixture-only" };
        },
      },
      glaze,
      signal,
    ),
    design,
  );
});
test("reject provider failures and malformed geometry", async () => {
  const { signal } = new AbortController();
  await assert.rejects(
    requestDesign(
      {
        ...pottery,
        async generate() {
          throw new Error("offline");
        },
      },
      glaze,
      signal,
    ),
    /offline/,
  );
  for (const profile of [
    null,
    [],
    Array(129).fill([1, 1]),
    [
      [0, 0],
      [1, 1],
      [Infinity, 2],
    ],
    [
      [0, 0],
      [1, 1],
      [-1, 2],
    ],
  ]) {
    await assert.rejects(
      requestDesign(
        {
          ...pottery,
          async generate() {
            return { glaze, profile };
          },
        },
        glaze,
        signal,
      ),
      /Invalid pottery/,
    );
  }
});
test("discard late provider results after cancellation", async () => {
  const controller = new AbortController();
  const pending = requestDesign(
    {
      ...pottery,
      async generate() {
        return pottery.generate(glaze, new AbortController().signal);
      },
    },
    glaze,
    controller.signal,
  );
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
});
