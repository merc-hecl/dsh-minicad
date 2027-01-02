import { readFeatureOperations } from "./features.js";
import { readEditOperations, readMeasurementTypes } from "./cad-schema.js";
import { sketchSolveInput } from "./sketch.js";

export function createWorkspace(call, target) {
  const { modelFile, expectedRevision } = target;
  const request = (method, args) => call(method, { ...args, modelFile, expectedRevision, preserveSelection: true });
  const open = result => createWorkspace(call, { modelFile: result.modelFile, expectedRevision: result.head });
  const save = async (method, args) => open(await request(method, args));
  const trial = (method, args) => request(method, { ...args, commit: false });
  const build = (source, { parameters, inputs, part, checks } = {}) => ({ source, parameters, inputs, part, checks });
  const snapshot = runId => runId === undefined ? { revision: expectedRevision } : { runId };
  return {
    modelFile, revision: expectedRevision,
    project: () => request("get"),
    open: async file => {
      const project = await request("get");
      const model = project.models.find(item => item.modelFile === file);
      if (!model && file !== modelFile) throw new Error("Unknown modelFile: " + file);
      return open(model ?? project);
    },
    document: runId => request("document", snapshot(runId)),
    solveSketch: (drawing, drag) => request("solve_sketch", sketchSolveInput(drawing, drag)),
    graph: (root, runId) => request("graph", { ...snapshot(runId), root }),
    relationships: runId => request("relationships", snapshot(runId)),
    featureOperations: op => readFeatureOperations(op),
    editOperations: (op, group) => readEditOperations({ op, group }),
    measurementTypes: kind => readMeasurementTypes({ kind }),
    commands: filter => request("command_schema", filter),
    context: (featureId, command) => request("context", { featureId, command }),
    setContext: patch => request("set_context", { patch }),
    readPanel: () => request("read_panel"),
    publishPanel: panel => request("publish_panel", { panel }),
    previewPanel: (panelId, values, summary, repairs) => request("trial_panel", { panelId, values, summary, repairs }),
    applyPanel: (panelId, values, summary, repairs) => save("apply_panel", { panelId, values, summary, repairs }),
    query: (requests, runId) => request("execute", { requests, runId }),
    geometry: (kind, selector, runId) => request("query", { kind, selector, runId }),
    trace: (reference, runId) => request("trace", { reference, runId }),
    fit: (pairs, tolerance, runId) => request("fit", { pairs, tolerance, runId }),
    motion: (range, runId) => request("motion", { ...range, runId }),
    measure: (measurements, runId) => request("measure", { measurements, runId }),
    check: (checks, runId) => request("check", { checks, runId }),
    inspect: (runId, pairs, tolerance) => request("inspect", { runId, pairs, tolerance }),
    evaluate: (cases, options) => request("evaluate", { ...options, cases }),
    handoff: options => request("handoff", options),
    fork: options => save("workspace", { ...options, action: "fork" }),
    build: (source, summary, options) => save("build", { ...build(source, options), summary }),
    importModel: (file, summary, metadataFile, checks) => save("import", { file, summary, metadataFile, checks }),
    setGeometryIdFormat: (formats, summary) => save("set_geometry_id_format", { ...formats, summary }),
    edit: (operations, summary, checks) => save("execute", { operations, summary, checks }),
    editDirect: (operations, summary, checks, parameters) => save("edit", { operations, summary, checks, parameters }),
    editRelationships: (operations, summary, checks) => save("edit_relationships", { operations, summary, checks }),
    validate: (operations, checks) => request("validate_commands", { operations, checks }),
    diagnose: (operations, checks) => request("validate_commands", { operations, checks, diagnose: true }),
    trial: (operations, checks) => trial("execute", { operations, checks }),
    trialBuild: (source, options) => trial("build", build(source, options)),
    trialImport: (file, metadataFile, checks) => trial("import", { file, metadataFile, checks }),
    trialDirect: (operations, checks, parameters) => trial("edit", { operations, checks, parameters }),
    trialRelationships: (operations, checks) => trial("edit_relationships", { operations, checks }),
    commit: (runId, summary, checks) => save("commit", { runId, summary, checks }),
    undo: () => save("undo"),
    redo: () => save("redo"),
    restore: revision => save("restore", { revision }),
    exportSource: async (featureId, format) => {
      const { name, path, mediaType, report } = await request("export", { format, featureId, revision: expectedRevision });
      return { name, path, mediaType, report };
    },
    exportDrawing: async (drawingId, language) => {
      const { name, path, mediaType, report } = await request("export", { format: "svg", drawingId, language, revision: expectedRevision });
      return { name, path, mediaType, report };
    },
    export: async (format, part, scope) => {
      const { name, path, mediaType, report } = await request("export", { format, part, scope, revision: expectedRevision });
      return { name, path, mediaType, report };
    },
    compareRevision: targetRevision => request("compare_geometry", { baseRevision: expectedRevision, targetRevision }),
    compareTrial: runId => request("compare_geometry", { baseRevision: expectedRevision, runId }),
    archive: async () => { await request("workspace", { action: "archive" }); },
    reopen: async () => { await request("workspace", { action: "reopen" }); },
  };
}
