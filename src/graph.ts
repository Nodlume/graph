/**
 * In-memory `Graph` class: node and edge storage, degree and reachability
 * queries, BFS/DFS traversal, topological sort, cycle detection,
 * Dijkstra, connected components, mapping and subgraph extraction.
 */
import type { NodeId, GraphNode, Edge, GraphOptions, Visitor, NodePredicate } from "./types.js";

function normalizeNodeId(id: NodeId): NodeId {
  if ((typeof id !== "string" && typeof id !== "number") || Number.isNaN(id)) {
    throw new TypeError("NodeId must be a string or non-NaN number");
  }
  return id === 0 ? 0 : id;
}

function lookupNodeId(id: NodeId): NodeId | undefined {
  if ((typeof id !== "string" && typeof id !== "number") || Number.isNaN(id)) {
    return undefined;
  }
  return id === 0 ? 0 : id;
}

function assertFiniteWeight(weight: number): number {
  if (typeof weight !== "number" || !Number.isFinite(weight)) {
    throw new RangeError("Edge weight must be a finite number");
  }
  return weight === 0 ? 0 : weight;
}

interface HeapItem {
  id: NodeId;
  d: number;
}

function heapPush(heap: HeapItem[], item: HeapItem): void {
  heap.push(item);
  let i = heap.length - 1;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (heap[p]!.d <= heap[i]!.d) break;
    const tmp = heap[p]!;
    heap[p] = heap[i]!;
    heap[i] = tmp;
    i = p;
  }
}

function heapPop(heap: HeapItem[]): HeapItem {
  const top = heap[0]!;
  const last = heap.pop()!;
  if (heap.length > 0) {
    heap[0] = last;
    let i = 0;
    const n = heap.length;
    while (true) {
      let smallest = i;
      const l = 2 * i + 1;
      const r = l + 1;
      if (l < n && heap[l]!.d < heap[smallest]!.d) smallest = l;
      if (r < n && heap[r]!.d < heap[smallest]!.d) smallest = r;
      if (smallest === i) break;
      const tmp = heap[i]!;
      heap[i] = heap[smallest]!;
      heap[smallest] = tmp;
      i = smallest;
    }
  }
  return top;
}

/**
 * Generic graph with adjacency-list representation.
 * Supports directed and undirected graphs, weighted edges, and common traversals.
 * Undirected edges are stored as a pair of mirrored directed edges, so
 * per-node edge lists contain both directions.
 *
 * @typeParam T - Node data type
 * @typeParam E - Edge data type
 */
export class Graph<T = unknown, E = unknown> {
  readonly #directed: boolean;
  #nodes = new Map<NodeId, GraphNode<T>>();
  #adjOut = new Map<NodeId, Edge<E>[]>();
  #adjIn = new Map<NodeId, Edge<E>[]>();
  /** Undirected only: links each stored edge to its mirrored twin, both ways. */
  #mirrors = new WeakMap<Edge<E>, Edge<E>>();
  /** Undirected only: the mirrored half of each pair, skipped by `edges()`. */
  #mirrorHalves = new WeakSet<Edge<E>>();
  /** Original endpoints of each stored edge so mutation cannot break detachment. */
  #edgeEnds = new WeakMap<Edge<E>, { readonly from: NodeId; readonly to: NodeId }>();

  /** Graphs are directed unless `opts.directed` is explicitly `false`. */
  constructor(opts: GraphOptions = {}) {
    this.#directed = opts.directed ?? true;
  }

  get directed(): boolean {
    return this.#directed;
  }

  // ── Node operations ──────────────────────────────────────────────

  /** Adds or replaces a node's data; existing edges on `id` are kept. Chainable. */
  addNode(id: NodeId, data: T): this {
    const norm = normalizeNodeId(id);
    this.#nodes.set(norm, { id: norm, data });
    if (!this.#adjOut.has(norm)) this.#adjOut.set(norm, []);
    if (!this.#adjIn.has(norm)) this.#adjIn.set(norm, []);
    return this;
  }

  getNode(id: NodeId): GraphNode<T> | undefined {
    const norm = lookupNodeId(id);
    return norm === undefined ? undefined : this.#nodes.get(norm);
  }

  hasNode(id: NodeId): boolean {
    const norm = lookupNodeId(id);
    return norm !== undefined && this.#nodes.has(norm);
  }

  /**
   * Deletes a node and every edge touching it, parallel edges included;
   * returns false if `id` was not a registered node.
   */
  removeNode(id: NodeId): boolean {
    const norm = lookupNodeId(id);
    if (norm === undefined || !this.#nodes.has(norm)) return false;

    const out = this.#adjOut.get(norm) ?? [];
    const incoming = this.#adjIn.get(norm) ?? [];
    const affectedIn = new Set<NodeId>();
    const affectedOut = new Set<NodeId>();

    for (const e of out) {
      const ends = this.#edgeEnds.get(e);
      this.#edgeEnds.delete(e);
      const twin = this.#mirrors.get(e);
      if (twin) {
        this.#mirrors.delete(e);
        this.#mirrors.delete(twin);
      }
      const target = ends ? ends.to : e.to;
      if (!Object.is(target, norm)) affectedIn.add(target);
    }
    for (const e of incoming) {
      const ends = this.#edgeEnds.get(e);
      this.#edgeEnds.delete(e);
      const twin = this.#mirrors.get(e);
      if (twin) {
        this.#mirrors.delete(e);
        this.#mirrors.delete(twin);
      }
      const source = ends ? ends.from : e.from;
      if (!Object.is(source, norm)) affectedOut.add(source);
    }

    this.#nodes.delete(norm);
    this.#adjOut.delete(norm);
    this.#adjIn.delete(norm);

    for (const targetId of affectedIn) {
      const list = this.#adjIn.get(targetId);
      if (list) {
        this.#adjIn.set(
          targetId,
          list.filter((e) => {
            const ends = this.#edgeEnds.get(e);
            return ends !== undefined && ends.from !== norm;
          })
        );
      }
    }
    for (const sourceId of affectedOut) {
      const list = this.#adjOut.get(sourceId);
      if (list) {
        this.#adjOut.set(
          sourceId,
          list.filter((e) => {
            const ends = this.#edgeEnds.get(e);
            return ends !== undefined && ends.to !== norm;
          })
        );
      }
    }
    return true;
  }

  get nodeCount(): number {
    return this.#nodes.size;
  }

  nodeIds(): NodeId[] {
    return [...this.#nodes.keys()];
  }

  nodeEntries(): GraphNode<T>[] {
    return [...this.#nodes.values()];
  }

  // ── Edge operations ──────────────────────────────────────────────

  /**
   * Appends an edge (weight defaults to 1); parallel edges are allowed. Missing
   * endpoints are automatically created with `undefined` data. Chainable.
   */
  addEdge(from: NodeId, to: NodeId, weight = 1, data?: E): this {
    const normFrom = this.#ensureNode(from);
    const normTo = this.#ensureNode(to);
    const normWeight = assertFiniteWeight(weight);
    const edge: Edge<E> = { from: normFrom, to: normTo, weight: normWeight, data: data as E };
    this.#edgeEnds.set(edge, { from: normFrom, to: normTo });
    this.#adjOut.get(normFrom)!.push(edge);
    this.#adjIn.get(normTo)!.push(edge);
    if (!this.#directed) {
      const reverse: Edge<E> = { from: normTo, to: normFrom, weight: normWeight, data: data as E };
      this.#edgeEnds.set(reverse, { from: normTo, to: normFrom });
      this.#adjOut.get(normTo)!.push(reverse);
      this.#adjIn.get(normFrom)!.push(reverse);
      this.#mirrors.set(edge, reverse);
      this.#mirrors.set(reverse, edge);
      this.#mirrorHalves.add(reverse);
    }
    return this;
  }

  /** First stored edge from `from` to `to`; use `getEdges` when parallel edges are possible. */
  getEdge(from: NodeId, to: NodeId): Edge<E> | undefined {
    const normFrom = lookupNodeId(from);
    const normTo = lookupNodeId(to);
    if (normFrom === undefined || normTo === undefined) return undefined;
    return this.#adjOut.get(normFrom)?.find((e) => {
      const ends = this.#edgeEnds.get(e);
      return ends !== undefined && ends.to === normTo;
    });
  }

  /**
   * Every stored edge from `from` to `to`, in insertion order. The returned
   * objects are the stored edges, so one can be passed to `removeEdge(edge)`
   * to remove exactly that edge.
   */
  getEdges(from: NodeId, to: NodeId): Edge<E>[] {
    const normFrom = lookupNodeId(from);
    const normTo = lookupNodeId(to);
    if (normFrom === undefined || normTo === undefined) return [];
    return (this.#adjOut.get(normFrom) ?? []).filter((e) => {
      const ends = this.#edgeEnds.get(e);
      return (
        ends !== undefined &&
        ends.to === normTo &&
        (normFrom !== normTo || !this.#mirrorHalves.has(e))
      );
    });
  }

  hasEdge(from: NodeId, to: NodeId): boolean {
    return this.getEdge(from, to) !== undefined;
  }

  /**
   * Removes one edge (and its mirror when undirected); returns false if none
   * was removed.
   *
   * - `removeEdge(from, to)` removes the first `from`→`to` edge, as `getEdge` returns it.
   * - `removeEdge(edge)` removes exactly that stored edge, as returned by
   *   `getEdge`, `getEdges`, `outEdges`, `inEdges` or `edges`. Use this form
   *   to pick one of several parallel edges.
   */
  removeEdge(edge: Edge<E>): boolean;
  removeEdge(from: NodeId, to: NodeId): boolean;
  removeEdge(fromOrEdge: NodeId | Edge<E>, to?: NodeId): boolean {
    if (arguments.length >= 2) {
      if (typeof fromOrEdge !== "string" && typeof fromOrEdge !== "number") return false;
      const edge = this.getEdge(fromOrEdge, to as NodeId);
      return edge !== undefined && this.#removeEdgeRef(edge);
    }
    if (fromOrEdge === null || typeof fromOrEdge !== "object") return false;
    return this.#removeEdgeRef(fromOrEdge);
  }

  /** Number of edges; undirected edges count once despite being stored twice. */
  get edgeCount(): number {
    let count = 0;
    for (const [, edges] of this.#adjOut) count += edges.length;
    return this.#directed ? count : count / 2;
  }

  /**
   * All edges. For undirected graphs each edge is returned once, in the
   * direction it was added; parallel edges are kept, so the length always
   * equals `edgeCount`.
   */
  edges(): Edge<E>[] {
    const all: Edge<E>[] = [];
    for (const [, edges] of this.#adjOut) {
      for (const e of edges) if (!this.#mirrorHalves.has(e)) all.push(e);
    }
    return all;
  }

  /** Outgoing neighbors of a node. */
  neighbors(id: NodeId): NodeId[] {
    const norm = lookupNodeId(id);
    if (norm === undefined) return [];
    return (this.#adjOut.get(norm) ?? []).map((e) => this.#edgeEnds.get(e)!.to);
  }

  /** Outgoing edges from a node. */
  outEdges(id: NodeId): Edge<E>[] {
    const norm = lookupNodeId(id);
    if (norm === undefined) return [];
    return [...(this.#adjOut.get(norm) ?? [])];
  }

  /** Incoming edges to a node (always available, even for undirected). */
  inEdges(id: NodeId): Edge<E>[] {
    const norm = lookupNodeId(id);
    if (norm === undefined) return [];
    return [...(this.#adjIn.get(norm) ?? [])];
  }

  /** Out-degree of a node. */
  outDegree(id: NodeId): number {
    const norm = lookupNodeId(id);
    if (norm === undefined) return 0;
    return (this.#adjOut.get(norm) ?? []).length;
  }

  /** In-degree of a node. */
  inDegree(id: NodeId): number {
    const norm = lookupNodeId(id);
    if (norm === undefined) return 0;
    return (this.#adjIn.get(norm) ?? []).length;
  }

  /** Total degree: in + out (for undirected, equals the number of incident edges). */
  degree(id: NodeId): number {
    return this.#directed
      ? this.inDegree(id) + this.outDegree(id)
      : this.outDegree(id);
  }

  // ── Node-level helpers (for custom traversals) ───────────────────

  /** Predecessor node ids — nodes with an edge pointing *to* this node. */
  predecessors(id: NodeId): NodeId[] {
    const norm = lookupNodeId(id);
    if (norm === undefined) return [];
    return (this.#adjIn.get(norm) ?? []).map((e) => this.#edgeEnds.get(e)!.from);
  }

  /** Successor node ids — same as `neighbors`, nodes this node points *to*. */
  successors(id: NodeId): NodeId[] {
    return this.neighbors(id);
  }

  /**
   * All directly connected node ids (union of predecessors and successors).
   * For undirected graphs this equals `neighbors`. For directed graphs it
   * includes both incoming and outgoing connections, deduplicated.
   */
  connectedNodes(id: NodeId): NodeId[] {
    if (!this.#directed) return this.neighbors(id);
    const norm = lookupNodeId(id);
    if (norm === undefined) return [];
    const set = new Set<NodeId>();
    for (const e of this.#adjOut.get(norm) ?? []) set.add(this.#edgeEnds.get(e)!.to);
    for (const e of this.#adjIn.get(norm) ?? []) set.add(this.#edgeEnds.get(e)!.from);
    return [...set];
  }

  /** Whether `id` is a source (no incoming edges). Directed only — always false for undirected. */
  isSource(id: NodeId): boolean {
    return this.#directed && this.inDegree(id) === 0 && this.hasNode(id);
  }

  /** Whether `id` is a sink (no outgoing edges). Directed only — always false for undirected. */
  isSink(id: NodeId): boolean {
    return this.#directed && this.outDegree(id) === 0 && this.hasNode(id);
  }

  /** Whether `id` has no edges at all. */
  isIsolated(id: NodeId): boolean {
    return this.degree(id) === 0 && this.hasNode(id);
  }

  /** All source nodes (in-degree 0). Directed graphs only. */
  sources(): NodeId[] {
    if (!this.#directed) return [];
    return this.nodeIds().filter((id) => this.inDegree(id) === 0);
  }

  /** All sink nodes (out-degree 0). Directed graphs only. */
  sinks(): NodeId[] {
    if (!this.#directed) return [];
    return this.nodeIds().filter((id) => this.outDegree(id) === 0);
  }

  /** All isolated nodes (degree 0). */
  isolatedNodes(): NodeId[] {
    return this.nodeIds().filter((id) => this.degree(id) === 0);
  }

  /**
   * All nodes reachable from `id` (transitive closure of successors).
   * Does not include `id` itself unless there is a cycle back to it.
   */
  reachableFrom(id: NodeId): Set<NodeId> {
    const reached = new Set<NodeId>();
    const stack: NodeId[] = [...this.neighbors(id)];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (reached.has(cur)) continue;
      reached.add(cur);
      for (const next of this.neighbors(cur)) {
        if (!reached.has(next)) stack.push(next);
      }
    }
    return reached;
  }

  /**
   * All nodes that can reach `id` (transitive closure of predecessors).
   * Does not include `id` itself unless there is a cycle.
   */
  reachableTo(id: NodeId): Set<NodeId> {
    const reached = new Set<NodeId>();
    const stack: NodeId[] = [...this.predecessors(id)];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (reached.has(cur)) continue;
      reached.add(cur);
      for (const prev of this.predecessors(cur)) {
        if (!reached.has(prev)) stack.push(prev);
      }
    }
    return reached;
  }

  // ── Traversals ───────────────────────────────────────────────────

  /** Breadth-first traversal from a start node. */
  bfs(start: NodeId, visitor: Visitor<T>): void {
    const normStart = lookupNodeId(start);
    if (normStart === undefined || !this.#nodes.has(normStart)) return;
    const visited = new Set<NodeId>([normStart]);
    const queue: Array<{ id: NodeId; depth: number }> = [{ id: normStart, depth: 0 }];
    let head = 0;
    while (head < queue.length) {
      const { id, depth } = queue[head++]!;
      const node = this.#nodes.get(id);
      if (!node) continue;
      if (visitor(node, depth) === false) return;
      for (const nId of this.neighbors(id)) {
        if (!visited.has(nId)) {
          visited.add(nId);
          queue.push({ id: nId, depth: depth + 1 });
        }
      }
    }
  }

  /** Depth-first traversal from a start node (iterative). */
  dfs(start: NodeId, visitor: Visitor<T>): void {
    const normStart = lookupNodeId(start);
    if (normStart === undefined || !this.#nodes.has(normStart)) return;
    const visited = new Set<NodeId>();
    const stack: Array<{ id: NodeId; depth: number }> = [{ id: normStart, depth: 0 }];
    while (stack.length > 0) {
      const { id, depth } = stack.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      const node = this.#nodes.get(id);
      if (!node) continue;
      if (visitor(node, depth) === false) return;
      // Push neighbors in reverse so the first neighbor is visited first
      const nbrs = this.neighbors(id);
      for (let i = nbrs.length - 1; i >= 0; i--) {
        if (!visited.has(nbrs[i]!)) stack.push({ id: nbrs[i]!, depth: depth + 1 });
      }
    }
  }

  /** Find a node matching a predicate via BFS. */
  findBfs(start: NodeId, predicate: NodePredicate<T>): GraphNode<T> | undefined {
    let found: GraphNode<T> | undefined;
    this.bfs(start, (node) => {
      if (predicate(node)) {
        found = node;
        return false;
      }
    });
    return found;
  }

  /** Find a node matching a predicate via DFS. */
  findDfs(start: NodeId, predicate: NodePredicate<T>): GraphNode<T> | undefined {
    let found: GraphNode<T> | undefined;
    this.dfs(start, (node) => {
      if (predicate(node)) {
        found = node;
        return false;
      }
    });
    return found;
  }

  // ── Algorithms ───────────────────────────────────────────────────

  /**
   * Topological sort (Kahn's algorithm). Returns node ids in topological order.
   * Throws if the graph is undirected or has a cycle.
   */
  topologicalSort(): NodeId[] {
    if (!this.#directed) throw new Error("Topological sort requires a directed graph");
    const inDeg = new Map<NodeId, number>();
    for (const id of this.#nodes.keys()) inDeg.set(id, 0);
    for (const [, edges] of this.#adjOut) {
      for (const e of edges) {
        const to = this.#edgeEnds.get(e)!.to;
        inDeg.set(to, (inDeg.get(to) ?? 0) + 1);
      }
    }
    const queue: NodeId[] = [];
    for (const [id, deg] of inDeg) if (deg === 0) queue.push(id);
    const result: NodeId[] = [];
    let head = 0;
    while (head < queue.length) {
      const id = queue[head++]!;
      result.push(id);
      for (const e of this.#adjOut.get(id) ?? []) {
        const to = this.#edgeEnds.get(e)!.to;
        const newDeg = inDeg.get(to)! - 1;
        inDeg.set(to, newDeg);
        if (newDeg === 0) queue.push(to);
      }
    }
    if (result.length !== this.#nodes.size) throw new Error("Graph contains a cycle");
    return result;
  }

  /** Detect whether the graph contains a cycle. */
  hasCycle(): boolean {
    if (this.#directed) {
      // Iterative DFS: white(0)/gray(1)/black(2)
      const color = new Map<NodeId, number>();
      for (const id of this.#nodes.keys()) color.set(id, 0);
      const stack: Array<{ id: NodeId; idx: number }> = [];

      for (const startId of this.#nodes.keys()) {
        if (color.get(startId) !== 0) continue;
        color.set(startId, 1);
        stack.push({ id: startId, idx: 0 });

        while (stack.length > 0) {
          const frame = stack[stack.length - 1]!;
          const edges = this.#adjOut.get(frame.id) ?? [];
          if (frame.idx < edges.length) {
            const e = edges[frame.idx++]!;
            const to = this.#edgeEnds.get(e)!.to;
            const c = color.get(to) ?? 0;
            if (c === 1) return true;
            if (c === 0) {
              color.set(to, 1);
              stack.push({ id: to, idx: 0 });
            }
          } else {
            color.set(frame.id, 2);
            stack.pop();
          }
        }
      }
      return false;
    } else {
      // Union-Find for undirected
      const parent = new Map<NodeId, NodeId>();
      const find = (x: NodeId): NodeId => {
        while (!Object.is(parent.get(x), x)) {
          const p = parent.get(x)!;
          parent.set(x, parent.get(p)!);
          x = parent.get(x)!;
        }
        return x;
      };
      for (const id of this.#nodes.keys()) parent.set(id, id);
      for (const edge of this.edges()) {
        const ends = this.#edgeEnds.get(edge)!;
        const rootA = find(ends.from);
        const rootB = find(ends.to);
        if (Object.is(rootA, rootB)) return true;
        parent.set(rootA, rootB);
      }
      return false;
    }
  }

  /**
   * Dijkstra's shortest path from `start` to `end`.
   * Returns `{ distance, path }` or `undefined` if unreachable or if either
   * endpoint is absent from the graph.
   * Throws `RangeError` if the graph contains negative or non-finite edge weights.
   */
  dijkstra(
    start: NodeId,
    end: NodeId
  ): { distance: number; path: NodeId[] } | undefined {
    const normStart = lookupNodeId(start);
    const normEnd = lookupNodeId(end);
    for (const [, edges] of this.#adjOut) {
      for (const e of edges) {
        if (typeof e.weight !== "number" || !Number.isFinite(e.weight) || e.weight < 0) {
          throw new RangeError("Dijkstra requires finite non-negative edge weights");
        }
      }
    }
    if (
      normStart === undefined ||
      normEnd === undefined ||
      !this.#nodes.has(normStart) ||
      !this.#nodes.has(normEnd)
    ) {
      return undefined;
    }

    const dist = new Map<NodeId, number>();
    const prev = new Map<NodeId, NodeId | null>();
    const visited = new Set<NodeId>();
    const pq: HeapItem[] = [];

    for (const id of this.#nodes.keys()) dist.set(id, Infinity);
    dist.set(normStart, 0);
    prev.set(normStart, null);
    heapPush(pq, { id: normStart, d: 0 });

    while (pq.length > 0) {
      const { id, d } = heapPop(pq);
      if (visited.has(id) || d > dist.get(id)!) continue;
      visited.add(id);
      if (id === normEnd) break;
      for (const e of this.#adjOut.get(id) ?? []) {
        const to = this.#edgeEnds.get(e)!.to;
        if (visited.has(to)) continue;
        const alt = d + e.weight;
        if (!Number.isFinite(alt)) {
          throw new RangeError("Shortest-path distance overflowed finite number range");
        }
        if (alt < dist.get(to)!) {
          dist.set(to, alt);
          prev.set(to, id);
          heapPush(pq, { id: to, d: alt });
        }
      }
    }

    const finalDist = dist.get(normEnd);
    if (finalDist === undefined || finalDist === Infinity) return undefined;
    const path: NodeId[] = [];
    const seen = new Set<NodeId>();
    let cur: NodeId | null = normEnd;
    while (cur !== null) {
      if (seen.has(cur)) {
        throw new RangeError("Cyclic predecessor chain during path reconstruction");
      }
      seen.add(cur);
      path.push(cur);
      cur = prev.get(cur) ?? null;
    }
    path.reverse();
    return { distance: finalDist, path };
  }

  /**
   * Connected components (undirected) or weakly-connected components (directed).
   * Returns an array of node-id arrays, one per component.
   */
  connectedComponents(): NodeId[][] {
    const visited = new Set<NodeId>();
    const components: NodeId[][] = [];
    for (const id of this.#nodes.keys()) {
      if (visited.has(id)) continue;
      const component: NodeId[] = [];
      const queue: NodeId[] = [id];
      visited.add(id);
      let head = 0;
      while (head < queue.length) {
        const cur = queue[head++]!;
        component.push(cur);
        for (const e of this.#adjOut.get(cur) ?? []) {
          const to = this.#edgeEnds.get(e)!.to;
          if (!visited.has(to)) {
            visited.add(to);
            queue.push(to);
          }
        }
        if (this.#directed) {
          for (const e of this.#adjIn.get(cur) ?? []) {
            const from = this.#edgeEnds.get(e)!.from;
            if (!visited.has(from)) {
              visited.add(from);
              queue.push(from);
            }
          }
        }
      }
      components.push(component);
    }
    return components;
  }

  /**
   * Map over node data, producing a new graph with transformed data.
   * Edges and structure are preserved.
   */
  mapNodes<U>(fn: (node: GraphNode<T>) => U): Graph<U, E> {
    const g = new Graph<U, E>({ directed: this.#directed });
    for (const node of this.#nodes.values()) g.addNode(node.id, fn(node));
    for (const edge of this.edges()) {
      const ends = this.#edgeEnds.get(edge)!;
      g.addEdge(ends.from, ends.to, edge.weight, edge.data);
    }
    return g;
  }

  /** Create a subgraph containing only the given node ids. */
  subgraph(ids: Set<NodeId>): Graph<T, E> {
    const g = new Graph<T, E>({ directed: this.#directed });
    const selected = new Set<NodeId>();
    for (const id of ids) {
      const norm = lookupNodeId(id);
      if (norm === undefined) continue;
      const node = this.#nodes.get(norm);
      if (node) {
        selected.add(norm);
        g.addNode(norm, node.data);
      }
    }
    for (const from of selected) {
      for (const edge of this.#adjOut.get(from) ?? []) {
        if (!this.#directed && this.#mirrorHalves.has(edge)) continue;
        const ends = this.#edgeEnds.get(edge)!;
        if (selected.has(ends.to)) {
          g.addEdge(ends.from, ends.to, edge.weight, edge.data);
        }
      }
    }
    return g;
  }

  // ── Private helpers ──────────────────────────────────────────────

  #removeEdgeRef(edge: Edge<E>): boolean {
    if (!this.#detach(edge)) return false;
    const twin = this.#mirrors.get(edge);
    if (twin) {
      this.#detach(twin);
      this.#mirrors.delete(edge);
      this.#mirrors.delete(twin);
    }
    return true;
  }

  /** Removes one stored edge object from its out- and in-lists by identity. */
  #detach(edge: Edge<E>): boolean {
    const ends = this.#edgeEnds.get(edge);
    if (!ends) return false;
    const out = this.#adjOut.get(ends.from);
    const idx = out ? out.indexOf(edge) : -1;
    if (idx === -1) return false;
    out!.splice(idx, 1);
    const inEdges = this.#adjIn.get(ends.to);
    const iIdx = inEdges ? inEdges.indexOf(edge) : -1;
    if (iIdx !== -1) inEdges!.splice(iIdx, 1);
    this.#edgeEnds.delete(edge);
    return true;
  }

  #ensureNode(id: NodeId): NodeId {
    const norm = normalizeNodeId(id);
    if (!this.#nodes.has(norm)) {
      this.#nodes.set(norm, { id: norm, data: undefined as T });
    }
    if (!this.#adjOut.has(norm)) {
      this.#adjOut.set(norm, []);
      this.#adjIn.set(norm, []);
    }
    return norm;
  }
}
