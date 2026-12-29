// In-memory undo/redo stack for Files panel mutations (never persisted).
// Records are `{ kind: "move" | "copy", ... }` or `{ kind: "barrier", op }`.
export const MAX_UNDO = 20;

export class UndoStack {
  constructor(limit = MAX_UNDO) {
    this.limit = limit;
    this.undoList = [];
    this.redoList = [];
  }

  /** Records a new user mutation (or non-undoable barrier) and clears redo history. */
  record(entry) {
    if (!entry) return;
    if (entry.kind !== "barrier" && !entry.items?.length) return;
    this.undoList.push(entry);
    if (this.undoList.length > this.limit) this.undoList.shift();
    this.redoList.length = 0;
  }

  /** Restores an entry onto the undo stack (after redo or refused undo) without clearing redo. */
  pushUndo(entry) {
    if (!entry) return;
    if (entry.kind !== "barrier" && !entry.items?.length) return;
    this.undoList.push(entry);
    if (this.undoList.length > this.limit) this.undoList.shift();
  }

  pushRedo(entry) {
    if (!entry || !entry.items?.length) return;
    this.redoList.push(entry);
    if (this.redoList.length > this.limit) this.redoList.shift();
  }

  peekUndo() { return this.undoList.at(-1) ?? null; }
  peekRedo() { return this.redoList.at(-1) ?? null; }
  popUndo() { return this.undoList.pop() ?? null; }
  popRedo() { return this.redoList.pop() ?? null; }
  clear() { this.undoList.length = 0; this.redoList.length = 0; }
}
