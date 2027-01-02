import { Script } from "node:vm";
import * as cad from "@classcad/smlibwasm";
import { createWorkspace } from "../shared/workspace.js";
import { batchSchema } from "../shared/features.js";
import { validate } from "../shared/cad-schema.js";
import { editFeatures, queryObjects } from "./features.js";
import { diagnostic } from "./engineering.js";
import { checkShape, describeShape, inspectFit, measureShape, partInfo, solidMetrics, values } from "./model.js";
import { queryShape } from "./inspection.js";
import { Assembly } from "./assembly.js";
import { jsonValue } from "./files.js";
import { inspectDesign } from "./inspection-plan.js";
import { saveBatch } from "./handoff.js";
import { updateDrawings } from "./drawing.js";

export function evaluateBatch(context, args, store, key) {
  const { modelFile, expectedRevision, cases, requests, checks, measurements } = args;
  const input = Object.fromEntries(Object.entries(args).filter(([key, value]) => value !== undefined && Object.hasOwn(batchSchema.properties, key)));
  validate(input, batchSchema, "batch");
  const cache = new Map();
  const result = cad.scope(() => {
    const items = cases.map(({ id, parameters, operations }, index) => {
      try {
        const edits = Object.entries(parameters ?? {}).map(([id, value]) => ({ op: "set_parameter", id, value }));
        edits.push(...operations ?? []);
        const { shape, objects, featureModel, featureChanges } = editFeatures({
          ...context, cache, operations: edits, requests, resourceRead: () => {},
        });
        const scope = "experiment:" + index;
        const metrics = shape instanceof cad.Part || shape instanceof Assembly ? solidMetrics(shape) : describeShape(shape, true).metrics;
        return { index, id, metrics, featureChanges, parameters,
          ...(args.report && { parts: partInfo(shape), values: featureModel.values }),
          queries: args.queries?.map(q => queryShape(shape, expectedRevision, q.kind, q.selector, scope)),
          fit: args.pairs && inspectFit(shape, args.pairs, args.tolerance),
          inspection: inspectDesign({ checkShape, values }, shape, context.base?.state, edits, featureModel, scope, expectedRevision),
          drawings: updateDrawings(shape, context.base?.state, edits, featureModel, objects),
          results: requests && queryObjects(requests, objects, featureModel),
          measurements: measurements && measureShape(shape, values(measurements, featureModel.values), scope, expectedRevision, featureModel),
          validation: checks && checkShape(shape, values(checks, featureModel.values), scope, expectedRevision, featureModel) };
      } catch (error) {
        return { index, id, parameters, error: diagnostic(error) };
      }
    });
    const summary = { total: items.length, passed: 0, failed: 0, review: 0, errors: 0, unchecked: 0 };
    for (const item of items) {
      const saved = item.inspection?.summary;
      item.status = item.error || saved?.errors.length ? "errors" : saved?.unresolved.length ? "review"
        : saved?.failed.length || item.validation?.passed === false ? "failed"
        : saved?.accepted || item.validation?.passed ? "passed" : "unchecked";
      summary[item.status]++;
    }
    return { modelFile, revision: expectedRevision, items, summary };
  });
  if (args.report !== undefined) result.report = saveBatch(store, key, args, result, input);
  return result;
}

export async function runProgram(store, projectId, args) {
  const { source, parameters, modelFile, expectedRevision } = args;
  let queue = Promise.resolve();
  const call = (method, input) => {
    const request = structuredClone(input);
    const result = queue.then(() => store.dispatch(method, { ...request, projectId, contextId: args.contextId ?? "script", preserveSelection: true }));
    queue = result.then(() => {}, () => {});
    return result;
  };
  const workspace = createWorkspace(call, args);
  const program = new Script("(async (workspace, parameters) => {\n" + source + "\n})",
    { filename: "minicad-program.js", lineOffset: -1 }).runInThisContext();
  try {
    const result = await program(workspace, parameters);
    return { modelFile, revision: expectedRevision, result: jsonValue(result ?? null) };
  } finally {
    await queue;
  }
}
