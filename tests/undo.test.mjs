// Unit tests for the Files panel in-memory UndoStack.
import assert from "node:assert/strict";
import { test } from "node:test";
import { UndoStack, MAX_UNDO } from "../mods/herdr-ade/lib/undo.js";

test("UndoStack records entries, clears redo on new mutations, keeps barriers, and enforces cap", () => {
  assert.equal(MAX_UNDO, 20);
  const s = new UndoStack(3);

  // Empty / itemless non-barrier entries are ignored.
  s.record(null);
  s.record({ kind: "move", on: null, items: [] });
  assert.equal(s.peekUndo(), null);

  const e1 = { kind: "move", on: null, items: [{ from: "/a", to: "/b", dir: false }] };
  const e2 = { kind: "copy", srcOn: null, destOn: null, dest: "/d", items: [{ from: "/a", to: "/d/a", dir: false }] };
  const e3 = { kind: "barrier", op: "delete" };
  const e4 = { kind: "move", on: null, items: [{ from: "/c", to: "/d", dir: false }] };

  s.record(e1);
  s.record(e2);
  assert.equal(s.popUndo(), e2);
  s.pushRedo(e2);
  assert.equal(s.peekRedo(), e2);

  // Recording a barrier pushes onto undo AND clears redo.
  s.record(e3);
  assert.equal(s.peekUndo(), e3);
  assert.equal(s.peekRedo(), null);

  // pushUndo preserves redo.
  s.pushRedo(e2);
  s.pushUndo(e1);
  assert.equal(s.peekRedo(), e2);
  assert.equal(s.popUndo(), e1);

  // Cap of 3 evicts the oldest entry.
  s.record(e4);
  assert.equal(s.undoList.length, 3);
  assert.equal(s.undoList[0], e1);

  s.clear();
  assert.equal(s.peekUndo(), null);
  assert.equal(s.peekRedo(), null);
});
