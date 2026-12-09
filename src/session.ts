import { Graph } from "./graph.ts";
import { Store } from "./store.ts";

/** 一次 CLI 调用的会话：store + 派生图，写入后 reload 保持一致。 */
export class Session {
  store: Store;
  graph: Graph;

  constructor(root: string) {
    this.store = Store.open(root);
    this.graph = new Graph(this.store);
  }

  reload(): void {
    this.store.load();
    this.graph = new Graph(this.store);
  }
}
