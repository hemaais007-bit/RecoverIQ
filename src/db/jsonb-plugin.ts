/**
 * Kysely plugin that serializes JavaScript values for JSONB columns.
 *
 * `node-postgres` serializes a JavaScript array as a PostgreSQL array literal
 * (`{a,b}`) rather than JSON, which PostgreSQL rejects with error 22P02 when
 * the target column is `jsonb`. Plain objects are already serialized as JSON
 * by `node-postgres`, but arrays are not. PGlite happens to accept both.
 *
 * This plugin runs at query compilation time and converts plain objects and
 * arrays bound to known JSONB columns into JSON strings. PostgreSQL then casts
 * the text parameter to `jsonb` and returns a parsed value on read, so callers
 * keep working with structured data. The same plugin is registered for PGlite
 * test databases, keeping both drivers consistent.
 */

import {
  ColumnNode,
  ColumnUpdateNode,
  IdentifierNode,
  InsertQueryNode,
  OperationNodeTransformer,
  PrimitiveValueListNode,
  TableNode,
  UpdateQueryNode,
  ValueNode,
  ValueListNode,
  ValuesNode,
} from 'kysely';
import type {
  KyselyPlugin,
  PluginTransformQueryArgs,
  PluginTransformResultArgs,
  QueryResult,
  RootOperationNode,
  UnknownRow,
} from 'kysely';

/** JSONB columns keyed by table name. */
export const JSONB_COLUMNS: Readonly<Record<string, ReadonlySet<string>>> = {
  dossiers: new Set(['facts']),
  agent_traces: new Set(['input', 'output']),
  proposed_actions: new Set(['terms', 'evidence_ids']),
  approvals: new Set(['terms']),
  policy_decisions: new Set(['checks', 'failures']),
  outbox: new Set(['payload']),
  billing_effects: new Set(['payload', 'result']),
};

function tableNameOf(node: unknown): string | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const candidate = node as { kind?: string; table?: unknown; identifier?: unknown; name?: string };
  if (candidate.kind === 'TableNode') {
    const table = candidate.table as { identifier?: { name?: string } } | undefined;
    return table?.identifier?.name;
  }
  return undefined;
}

function columnNameOf(node: unknown): string | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const candidate = node as { kind?: string; column?: unknown; name?: string };
  if (candidate.kind === 'ColumnNode') {
    const column = candidate.column as { name?: string } | undefined;
    return column?.name;
  }
  if (candidate.kind === 'IdentifierNode') {
    return candidate.name;
  }
  return undefined;
}

function isPlainJson(value: unknown): value is object {
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return true;
  // Never touch Kysely operation nodes or other class instances.
  if ('kind' in (value as Record<string, unknown>)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

class JsonbSerializationTransformer extends OperationNodeTransformer {
  override   transformInsertQuery(node: InsertQueryNode, queryId?: unknown): InsertQueryNode {
    const transformed = super.transformInsertQuery(node, queryId as never);
    const table = tableNameOf(transformed.into);
    const jsonbCols = table ? JSONB_COLUMNS[table] : undefined;
    if (!jsonbCols || !transformed.columns || !transformed.values) return transformed;
    if (!ValuesNode.is(transformed.values)) return transformed;

    const colNames = transformed.columns.map((c) => columnNameOf(c));
    const jsonbIndexes = new Set(
      colNames.map((name, idx) => (name && jsonbCols.has(name) ? idx : -1)).filter((idx) => idx >= 0),
    );
    if (jsonbIndexes.size === 0) return transformed;

    const newRows = transformed.values.values.map((rowNode) => {
      if (PrimitiveValueListNode.is(rowNode)) {
        const newVals = rowNode.values.map((v, idx) => {
          if (!jsonbIndexes.has(idx)) return v;
          if (!isPlainJson(v)) return v;
          return JSON.stringify(v);
        });
        return PrimitiveValueListNode.create(newVals);
      }
      if (ValueListNode.is(rowNode)) {
        const newVals = rowNode.values.map((v, idx) => {
          if (!jsonbIndexes.has(idx) || !ValueNode.is(v)) return v;
          if (!isPlainJson(v.value)) return v;
          return ValueNode.create(JSON.stringify(v.value));
        });
        return ValueListNode.create(newVals);
      }
      return rowNode;
    });

    return {
      ...transformed,
      values: ValuesNode.create(newRows),
    } as InsertQueryNode;
  }

  override transformUpdateQuery(node: UpdateQueryNode, queryId?: unknown): UpdateQueryNode {
    const transformed = super.transformUpdateQuery(node, queryId as never);
    const table = tableNameOf(transformed.table);
    const jsonbCols = table ? JSONB_COLUMNS[table] : undefined;
    if (!jsonbCols || !transformed.updates) return transformed;

    const newUpdates = transformed.updates.map((cu) => {
      const colName = columnNameOf(cu.column);
      if (!colName || !jsonbCols.has(colName)) return cu;
      if (!ValueNode.is(cu.value)) return cu;
      if (!isPlainJson(cu.value.value)) return cu;
      return ColumnUpdateNode.create(cu.column, ValueNode.create(JSON.stringify(cu.value.value)));
    });

    return { ...transformed, updates: newUpdates } as UpdateQueryNode;
  }
}

export class JsonbSerializationPlugin implements KyselyPlugin {
  #transformer = new JsonbSerializationTransformer();

  transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
    return this.#transformer.transformNode(args.node, args.queryId) as RootOperationNode;
  }

  transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
    return Promise.resolve(args.result);
  }
}
