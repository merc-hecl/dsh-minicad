export function createWorkspace(call, target) {
  const { modelFile, expectedRevision } = target;
  const request = (method, args) => call(method, { ...args, modelFile, expectedRevision });
  const open = result => createWorkspace(call, { modelFile: result.modelFile, expectedRevision: result.head });
  const save = async (method, operations, summary, checks) => open(await request(method, { operations, summary, checks }));
  return {
    modelFile, revision: expectedRevision,
    document: () => request("document", { revision: expectedRevision }),
    graph: root => request("graph", { revision: expectedRevision, root }),
    commands: filter => request("command_schema", filter),
    context: featureId => request("context", { featureId }),
    query: (requests, runId) => request("execute", { requests, runId }),
    geometry: (kind, selector, runId) => request("query", { kind, selector, runId }),
    fit: (pairs, tolerance, runId) => request("fit", { pairs, tolerance, runId }),
    measure: (measurements, runId) => request("measure", { measurements, runId }),
    check: (checks, runId) => request("check", { checks, runId }),
    evaluate: (cases, options) => request("evaluate", { ...options, cases }),
    fork: async options => open(await request("workspace", { ...options, action: "fork" })),
    edit: (operations, summary, checks) => save("execute", operations, summary, checks),
    editDirect: (operations, summary, checks) => save("edit", operations, summary, checks),
    editBuilding: (operations, summary, checks) => save("edit_building", operations, summary, checks),
    editRelationships: (operations, summary, checks) => save("edit_relationships", operations, summary, checks),
    trial: (operations, checks) => request("execute", { operations, checks, commit: false }),
    commit: async (runId, summary, checks) => open(await request("commit", { runId, summary, checks })),
    restore: async revision => open(await request("restore", { revision })),
    export: async (format, part) => {
      const { name, path, mediaType } = await request("export", { format, part, revision: expectedRevision });
      return { name, path, mediaType };
    },
    compare: other => request("compare_geometry", { baseRevision: expectedRevision, targetModelFile: other.modelFile, targetRevision: other.revision }),
    adopt: async summary => open(await request("workspace", { action: "adopt", summary })),
    archive: async () => { await request("workspace", { action: "archive" }); },
  };
}
