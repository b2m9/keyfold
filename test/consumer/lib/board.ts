import {
  createDiffer,
  createMerger,
  DELETE,
  type CheckedOptions,
  type Delta,
  type GeneratedDelta,
  type MergeOptions,
  type Merger,
} from "@b2m9/keyfold";

export interface Board {
  title?: string;
  size: { width: number; height: number };
  cards: { id: string; text: string; subcards: Board["cards"] }[];
  parent?: Board;
}

export const options = {
  keyBy: { cards: "id", "cards[].subcards": "id" },
  replace: ["size"],
} as const;

export const plainMerge = createMerger<Board>();
export const plainDiff = createDiffer<Board>();
export const merge = plainMerge.with(options);
export const diff = plainDiff.with(options);
export const inlineMerge = createMerger<Board>().with({ keyBy: { cards: "id" } });
export const configure = createMerger<Board>().with;
export const configureDiffer = createDiffer<Board>().with;
export const factory = createMerger;
export const change = (a: Board, b: Board) => ({ delta: diff(a, b) });
export const rename = (title: string) => ({ title }) satisfies Delta<Board, typeof options>;
export const clear: Delta<Board, typeof options> = { title: DELETE };
export function makeStore<T>() {
  return <const O extends MergeOptions>(options: CheckedOptions<T, O>, state: T) =>
    new Store(createMerger<T>().with(options), state);
}
export class Store<T, O extends MergeOptions> {
  constructor(
    readonly merge: Merger<T, O>,
    public state: T,
  ) {}
  apply = (delta: Delta<T, O> | GeneratedDelta<T, O>) =>
    (this.state = this.merge(this.state, delta));
}
export const store = makeStore<Board>()(options, {} as Board);
