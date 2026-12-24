import {
  change,
  configure,
  diff,
  inlineMerge,
  merge,
  plainMerge,
  store,
  type Board,
} from "./out/board.js";
declare const board: Board;
merge(board, diff(board, board));
merge(board, change(board, board).delta);
merge(board, { cards: [{ id: "a", subcards: [{ id: "b", $delete: true }] }] });
store.apply({ cards: { $all: ["a"] } });
plainMerge(board, { size: { width: 1 } });
configure({ replace: ["parent"] })(board, { size: { width: 1 } });
// @ts-expect-error the declared policy replaces `size` whole
merge(board, { size: { width: 1 } });
// @ts-expect-error an unknown option throws, even without a value
configure({ keyBy: { cards: "id" }, replce: undefined });
// @ts-expect-error a generated delta stays with its policy
inlineMerge(board, diff(board, board));
