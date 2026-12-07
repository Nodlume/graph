/**
 * Shared type definitions for the graph package: node and edge shapes,
 * construction options, and the callback signatures used by traversal and
 * search methods.
 */

/** Unique identifier for a node — typically a string or number. */
export type NodeId = string | number;

/** A node in the graph, holding an id and arbitrary data. */
export interface GraphNode<T = unknown> {
  readonly id: NodeId;
  data: T;
}

/**
 * An edge from `from` to `to` carrying a numeric `weight` and payload `data`.
 * Both fields are required on the stored edge; the endpoints and weight are
 * read-only, while `data` can be mutated in place.
 */
export interface Edge<E = unknown> {
  readonly from: NodeId;
  readonly to: NodeId;
  readonly weight: number;
  data: E;
}

/** Options when constructing a graph. */
export interface GraphOptions {
  directed?: boolean;
}

/** Visitor callback for traversals. Return `false` to stop early. */
export type Visitor<T> = (node: GraphNode<T>, depth: number) => void | false;

/** Filter predicate for search methods. */
export type NodePredicate<T> = (node: GraphNode<T>) => boolean;

