import {
  object as schema,
  text as string,
  revision as integer,
  modelFile,
  reference,
  edgeParameters,
  operationsSchema,
  editOperationGroups,
  readEditOperations,
  readMeasurementTypes,
  measurementsSchema,
  checksSchema,
  toDshSchema,
  validate,
} from "../shared/cad-schema.js";
import { apiTopics } from "../kernel/api.js";
import { jsonValue } from "../kernel/files.js";
import { parameterPanelSchema } from "../shared/parameter-panel.js";
import { motionFields, motionRequired, relationshipKinds, relationshipOperationsSchema } from "../shared/relationships.js";
import { handoffSchema } from "../shared/delivery.js";
import { batchSchema, featureOperationsSchema, readFeatureOperations, repairsSchema, requestsSchema } from "../shared/features.js";
import { modelingPrompt } from "./prompts.js";
import { drawingSchema, dragSchema, sketchContract } from "../shared/sketch.js";
export const inject = ["tools", "minicad", "systemPrompt"];
const parameters = { type: "object", additionalProperties: true };
const summary = { ...string, description: "A concise, meaningful title for this modeling change in the user's language. Visible for trials and saved changes. Describe the change, such as 'Create the plate outline and hole pattern'; keep full dimensions in source, parameters and checks. Avoid placeholder names such as probe, probe2, test or debug." };
const target = { modelFile, expectedRevision: integer };
const readTarget = { ...target, runId: string };
const savedRevision = { type: "integer", minimum: 1 };
const buildOptions = { commit: { type: "boolean", default: true }, checks: checksSchema };
const idFormat = { ...string, description: "Exactly one numbering placeholder: {n}, or {n:1} to {n:9} for a minimum zero-padded width. Example: Face-{n:3} gives Face-001." };
const renderView = { type: "string", enum: ["isometric", "front", "top", "right"] };
const resultSchema = { type: "object", additionalProperties: true };
const textOutput = {
  schema: resultSchema,
  render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
};

export function apply(ctx) {
  ctx.systemPrompt.section({
    name: "minicad",
    order: 100,
    interpolate: false,
    text: modelingPrompt,
  });
  for (const tool of createCadTools(ctx.minicad.call, ctx.minicad.projectForSession, ctx)) {
    ctx.effect(() => ctx.tools.register(tool), `minicad: ${tool.name}`);
  }
}

function toolFailure(error) {
  if (error.name === "AbortError") return error;
  const { stderr, ...diagnostics } = error.diagnostics ?? {};
  const details = { code: error.code, status: error.status, phase: error.phase, operationIndex: error.operationIndex,
    operation: error.operation, runId: error.runId, validation: error.validation, details: error.details,
    diagnostics: Object.keys(diagnostics).length ? diagnostics : undefined };
  const message = error.localized?.en ?? error.message ?? String(error);
  const data = JSON.stringify(details);
  return Object.assign(new Error(data === "{}" ? message : message + "\n" + data, { cause: error }), details);
}

export function createCadTools(dispatch, projectForSession, ctx) {
  const tools = [];
  const register = (name, description, parameters, execute, output = textOutput) => {
    tools.push({
      name, description, parameters: toDshSchema(parameters), output,
      presentCall: () => ({ card: "generic", title: name, kind: "other" }),
      async execute(args, exec) {
        try {
          validate(args, parameters, name);
          const project = await projectForSession(exec.agent.id);
          return jsonValue(await execute(project, args, exec.signal, exec));
        } catch (error) {
          throw toolFailure(error);
        }
      },
    });
  };
  register(
    "cad_read_project",
    "Read the session model or a specified model. selectedModelFile is the independent workbench selection. cad_select_model changes only the session target. Use modelFile and head as the write target and expectedRevision. models includes workspaces and their origins. parameterPanel lists current fields and id for cad_read_panel, cad_preview_panel and cad_apply_panel. cad_document and cad_graph expose editable features, properties and dependencies.",
    schema({ modelFile }, []),
    async (project, args, signal, exec) => {
      const selected =
        args.modelFile === undefined
          ? project
          : await dispatch(
              "get",
              {
                projectId: project.id,
                contextId: "agent:" + exec.agent.id,
                modelFile: args.modelFile,
              },
              signal,
            );
      return selected;
    },
  );
  const call = (method) => async (project, args, signal, exec) => {
    const result = await dispatch(
      method,
      {
        ...args,
        projectId: project.id,
        contextId: "agent:" + exec.agent.id,
        preserveSelection: true,
      },
      signal,
    );
    const publishesModel = ["build", "import", "edit", "edit_relationships", "execute", "commit", "apply_panel"].includes(method);
    if (!publishesModel || (!result.committed && method !== "apply_panel")) return result;
    return { modelFile: result.modelFile, head: result.head, committed: result.committed,
      parameterPanelRecipes: result.parameterPanelRecipes, parameterPanel: result.parameterPanel,
      metrics: result.design.metrics, validation: result.design.validation, review: result.design.review,
      inspection: result.design.inspection,
      ...(result.design.parts === undefined ? {} : { parts: result.design.parts }),
      ...(result.design.relationships !== undefined || method === "edit_relationships" ? { relationships: result.design.relationships ?? [] } : {}),
      ...(result.design.featureModel ? { featureModel: result.design.featureModel } : {}),
      ...(result.design.properties ? { properties: result.design.properties } : {}),
      diagnostics: result.diagnostics };
  };
  const readRelationships = call("relationships");
  const adjustment = schema({ ...target, panelId: string, values: parameters, summary, repairs: repairsSchema,
    language: { type: "string", enum: ["zh", "en"] } }, ["modelFile", "expectedRevision", "panelId", "values"]);
  register("cad_read_panel",
    "Read a saved parameter panel at the current head. parameterPanel is null or includes id, fields, values keyed by field key, recipe, bindings and checks. Use its id as panelId and supply the complete values object when adjusting.",
    schema(target), call("read_panel"));
  register("cad_preview_panel",
    "Evaluate all saved panel fields with replacement values keyed by field key. Returns a candidate runId, metrics and any requested measurements and checks without changing the model. The candidate supports measurement, comparison, fork and cad_commit.",
    adjustment, call("trial_panel"));
  register("cad_apply_panel",
    "Apply the saved panel with a complete values object from cad_read_panel, including unchanged fields. Validates the panel ID, revision, field types and checks. Returns the new head and parameterPanel, or committed:false if unchanged.",
    adjustment, call("apply_panel"));
  register(
    "cad_publish_panel",
    "Publish a panel for modelFile at expectedRevision. Put title, fields and exactly one recipe inside panel. Use a key listed in cad_read_project.parameterPanelRecipes. An empty fields array clears or omits the panel. Give each field a unique key, type, label and saved initial value. Use zh/en titles and labels, including groups and options, and preserve user-provided names. Field types are number, integer, choice (with options) and toggle. Optional min/max set the slider range only. Numeric input can go beyond it. Integer sliders use whole numbers and need two valid values. The optional step sets the numeric input increment. Bind supported structured values with {parameter:'key'}. For relationshipOperations, use an update with the saved relationship ID and limits from cad_relationships. Joint angles are absolute degrees. For source, define build(parameters,cad); part scopes to one member and cad.current is the pinned baseline. Defaults must preserve current geometry and model parameters. Optional checks block saves outside the specified limits.",
    schema({ ...target, panel: parameterPanelSchema }, ["modelFile", "expectedRevision", "panel"]),
    call("publish_panel"),
  );
  register(
    "cad_build",
    "Evaluate an explicit plain JavaScript function build(parameters,cad) {...}, without import/export. Use cad.Location, cad.Box, etc.; SMLib names are not globals. cad.current is the saved exact model (null for a new model), or the selected assembly part when part is provided. Return the complete valid Part or assembly for that scope. Name a standalone solid with .named('Base plate'); create independent parts with cad.assembly([{id:'base',name:'Base',properties:{material:'40Cr',code:'BP-01'},shape:base},...]) and use unique, nonempty, stable IDs. Assembly members use world coordinates and remain separate when touching. Apply Booleans to member shapes and reassemble with cad.assembly. Assembly.part(id) throws for unknown IDs; Assembly.translate moves every member and Assembly.rotate takes an angle in degrees. cad.edit applies structured operations to an exact model using only the parameters passed to that call. cad.checkpoint(part,label) records intermediate solids. Source, parameters and inputs are archived with this execution and are not replayed by later edits. Declare additional filesystem inputs in inputs; cad.readModel reads and archives exact resources. commit:false evaluates without publishing.",
    schema({ ...target, ...buildOptions, source: string, parameters, part: string, inputs: { type: "array", items: string }, summary }, [
      "modelFile",
      "expectedRevision",
      "source",
      "summary",
    ]),
    call("build"),
  );
  register(
    "cad_query",
    "Query parts, faces, edges, solids, bores or vertex coordinates without mutation. Parts include stable id, objectId, properties (material, code and custom fields), featureIds and parameterIds. Parts/solids include color; faces include explicit color and inherited effectiveColor (#RRGGBB or null). Parts is empty for a standalone Part; copy_part can convert it to an assembly. Circular edges, spherical faces and cylindrical faces include geometricCenter; edges include endpoints and optional arc-length samples. Supports candidate runId.",
    schema(
      {
        ...readTarget,
        kind: { type: "string", enum: ["faces", "edges", "solids", "holes", "vertices", "parts"] },
        selector: reference,
        edgeParameters: { ...edgeParameters, description: "For kind:edges only. Fractions of arc length in [0,1]: 0=start, 1=end, 0.5=halfway; not raw curve parameters." },
      },
      ["modelFile", "expectedRevision", "kind"],
    ),
    call("query"),
  );
  register("cad_trace",
    "For an assembly member, occurrence.path identifies the picked slot and occurrence.uses lists all paths using its definition. " +
    "regions lists related face or edge selections with featureId, input path, count, area or length. " +
    "Trace a version-scoped face or edge to source features, datums, sketch constraints, pattern members and driving dimensions. Includes open curves and surfaces, wall thickness, profiles, paths and loft sections. For resolved dimensions use cad_execute set_dimension with the returned id, field and optional instance. Values use the field's units (radius and diameter differ). group describes inherited values, parameter the original binding. Check status for ambiguous, unresolved or untracked geometry. Supports runId.",
    schema({ ...readTarget, reference: string }, ["modelFile", "expectedRevision", "reference"]), call("trace"));
  register(
    "cad_set_geometry_id_format",
    "Change the saved model's face and/or edge display numbering and commit a new revision with the same geometry. Supply at least one format. Omitted formats are kept; an identical format does not create a revision.",
    schema({ ...target, faceFormat: idFormat, edgeFormat: idFormat, summary },
      ["modelFile", "expectedRevision", "summary"]),
    call("set_geometry_id_format"),
  );
  register(
    "cad_edit",
    "Apply one ordered operation batch to the saved exact model or create a new model. Use cad_edit_operations for an unfamiliar op or its exact fields. Combine solids, booleans, closed wire profiles, holes, face edits, transforms, patterns, naming and colors. Set name when creating a final solid or include rename before publishing. Use part for a stable assembly member ID. add_part, copy_part and remove_part manage independent components; when copying a standalone Part, part assigns its first ID and center translates only the copy. Parameters resolve this batch only; existing geometry is never rebuilt from source. commit:false evaluates without publishing.",
    schema(
      { ...target, ...buildOptions, operations: operationsSchema, parameters, summary },
      ["modelFile", "expectedRevision", "operations", "summary"],
    ),
    call("edit"),
  );
  register(
    "cad_edit_operations",
    "Discover cad_edit operations without changing the model. With no arguments, list groups and op names. Use group for descriptions in one group, or op for one operation's exact JSON Schema, units and selection guidance. Use cad_api for cad_build's JavaScript API.",
    schema({ group: { type: "string", enum: editOperationGroups }, op: string }, []),
    (_project, args) => readEditOperations(args),
  );
  register(
    "cad_commit",
    "Publish an evaluated candidate as one revision; retain the saved model on failure.",
    schema({ ...target, runId: string, checks: checksSchema, summary }, ["modelFile", "expectedRevision", "runId", "summary"]),
    call("commit"),
  );
  register(
    "cad_relationships",
    "Read direct-model relationships and kind contracts. Assembly mobility lists remaining translations and rotations, in world axes, relative to each parent. Unattached members have six degrees of freedom. Read cad_document.assembly.mates for assembly.compose definitions. Use revision for history or runId for a pending candidate. An issue identifies a relationship requiring rebind. For direct joints use part IDs from cad_query with kind:parts.",
    schema({ modelFile, revision: savedRevision, runId: string }, ["modelFile"]),
    async (...args) => ({ ...await readRelationships(...args), kinds: relationshipKinds }),
  );
  register(
    "cad_edit_relationships",
    "For direct models use cad_relationships for fixed, revolute and slider contracts. For assembly.compose use cad_execute set_mate, set_pose or remove_mate. define binds or replaces a relationship at the current pose; update sets its absolute value; remove detaches it. Use parent and child endpoints with entity:{kind:'part',id}. Use commit:false to inspect a candidate; then publish with cad_commit. A direct geometry edit of an endpoint can require rebind; inspect the affected parts and define the repaired relationship with the same ID.",
    schema({ ...target, ...buildOptions, operations: relationshipOperationsSchema, summary }, ["modelFile", "expectedRevision", "operations", "summary"]),
    call("edit_relationships"),
  );
  register(
    "cad_feature_operations",
    "List persistent cad_execute operation names or get the exact input schema for op. Includes set_parameter, set_dimension, properties and upsert. Use cad_command_schema for command-specific upsert inputs.",
    schema({ op: string }, []), (_project, args) => readFeatureOperations(args.op),
  );
  register(
    "cad_commands",
    "Search the shared CAD command catalog by group or substring. Mode feature creates a persistent object. Query and export use requests.",
    schema({ group: string, search: string }, []), async (...args) => ({ commands: await call("commands")(...args) }),
  );
  register(
    "cad_command_schema",
    "For face or edge references use {ref,kind,index,scope:'single'|'region'}. Indices are zero-based. Single picks need reselection on split or merge. Region follows all descendants of a shared source. " +
    "Read exact field names, units, cardinality and output for one command. acceptsMesh allows a mesh in the same field. Numbers accept {parameter:'id'}. Vectors are coordinate arrays, points are vectors, grid is rows of points. Axis accepts X/Y/Z or {origin,direction}, plane accepts XY/XZ/YZ or {origin,normal,xDir}. Geometry accepts '@id', {ref:'id',item:0} for indexed output, or {ref:'id',kind:'edges',selector:{parallelTo:[0,0,1]}}. Use kind faces/edges/solids and selectors e.g. position, geomType, nearest, facing, radius. pick selects a zero-based match. Plurals take references or arrays. A selection can also be upserted as a reusable named reference. Files are design-relative.",
    schema({ command: string }), async (...args) => (await call("command_schema")(...args))[0],
  );
  register("cad_solve_sketch",
    "Solve an XY sketch without saving. Read status, dof, conflicts, redundant, solved points and curves. Optional drag targets one point. " +
    "Use cad_command_schema for sketch.constrained to read relation signatures. Save drawing via cad_execute upsert inputs.drawing. " + sketchContract.description,
    schema({ ...target, drawing: drawingSchema, drag: dragSchema }, ["modelFile", "expectedRevision", "drawing"]), call("solve_sketch"));
  register(
    "cad_document",
    "For assembly.compose, assembly contains definitions, nested instances with paths and part IDs, a flattened bom of non-reference parts, resolved mates and mobility per slot relative to its parent with free directions in world coordinates. " +
    "Read objects for direct and parametric models: stable id, name, partId, properties, source, featureIds and parameterIds. featureModel holds parameters and features with original inputs, overrides and bindings. Drill patterns list instances; part arrays list outputs. product summarizes non-reference parts. inspection includes saved checks, results and feedback. Specify a revision or candidate runId, otherwise reads the current model.",
    schema({ modelFile, revision: savedRevision, runId: string }, ["modelFile"]), call("document"),
  );
  register("cad_graph",
    "Topology nodes record selection indices, source bindings, centers, planar normals, area or length. Use a region UID from cad_trace as root. " +
    "Input and dimension edges include inputs with a field, nested path and any override instance. Blocked features identify their direct blockers with blockedBy. " +
    "Query engineering nodes and dependency edges. Optional root is a UID or parameter:id, component:id, feature:id, object:id or part:id. Returns upstream and downstream closure. For parameter roots, dependentParts lists assembly members using that parameter. Trial review.parts lists changes to measured part properties.",
    schema({ modelFile, revision: savedRevision, runId: string, root: string }, ["modelFile"]), call("graph"));
  register("cad_workspace",
    "Fork an independent model from the head, revision or pending runId. Edit it using its own modelFile. Archive and reopen retain history.",
    schema({ ...target, action: { type: "string", enum: ["fork", "archive", "reopen"] }, revision: savedRevision, runId: string, name: string, summary },
      ["modelFile", "expectedRevision", "action"]), call("workspace"));
  register("cad_evaluate",
    "Rebuild independent cases on one revision without changing the model. Supply parameters and/or operations per case and optional requests, queries, measurements, checks or fit pairs. Only a named report saves JSON and CSV results into the project. Inspect status, saved checks and errors by row.",
    schema({ ...target, ...batchSchema.properties }, ["modelFile", "expectedRevision", "cases"]), call("evaluate"));
  register("cad_program",
    "Run trusted JavaScript in the modeling worker with the same local privileges as cad_build. Supply an async function body without imports or exports. The provided workspace supports model queries, edits, saved panels and branches. Use parameters for input. Each saved edit returns a new workspace handle. Return JSON. cad_api topic workspace lists signatures.",
    schema({ ...target, source: string, parameters }, ["modelFile", "expectedRevision", "source"]), call("program"));
  register("cad_select_model",
    "Select the default model for this session without moving the user’s canvas. A new user request starts from the model selected in the workbench.",
    schema(target), call("select_model"));
  register("cad_context",
    "Read the current committed change, actor, undone revisions, inspection results, active object, selections, editing feature and suggested commands. Set workbench:true to inspect the user’s context. Supply featureId for upstream and downstream impact, command or group for applicable inputs and unmet prerequisites.",
    schema({ ...target, workbench: { type: "boolean" }, featureId: string, command: string, group: string }, ["modelFile", "expectedRevision"]), call("context"));
  register("cad_set_context",
    "Update the session’s private scene without changing the user’s view or the revision. patch accepts active and isolate (object IDs or null), visibility (object ID to boolean), component, editing (feature ID or null), selection (array of {object,kind:'edges'|'faces',index} with object-local indices).",
    schema({ ...target, patch: parameters }), call("set_context"));
  register("cad_validate",
    "issue.input identifies a specific field and path; issue.fields lists possible inputs when several could be involved. issue.issues includes bounds and conflicts, issue.related names other involved fields. " +
    "issue.topology.reason distinguishes split, merged, ambiguous and missing geometry. Geometry choices include center and area or length. A region choice covers all descendants. " +
    "Evaluate feature operations and checks without writing history. With diagnose:true, a failed dependency or rebuild returns valid:false and issue with the input path, causes, affected features, dimensions and repair choices. Append the selected choice.operations to the original operations and validate again. Success includes featureChanges and blocked dependents.",
    schema({ ...target, operations: featureOperationsSchema, checks: checksSchema, diagnose: { type: "boolean" } }, ["modelFile", "expectedRevision", "operations"]),
    call("validate_commands"));
  register("cad_undo", "Move to the parent revision. Keep the branch available for redo.", schema(target), call("undo"));
  register("cad_redo", "Reapply the last undone revision.", schema(target), call("redo"));
  register(
    "cad_execute",
    "Use assembly.compose with members [{id,ref,translation?,rotation?}] to place earlier parts or subassemblies. Repeated refs share a definition. replace_member changes one slot in every use of its parent. make_independent copies a definition for that slot. For a unique nested change, detach shared parents first. Use properties on feature:<ref> for code and material. " +
    "Use files.stepImport or files.solidcraft for a versioned external feature. update_external reloads a file or edits .sc parameters from cad_document. Review external plane and hole changes in review.external. " +
    "Use {ref,kind:'faces',index,scope:'region'} to follow a whole area through splits, or omit scope for a single pick. Save a reusable select.region with body and faces. Use '@id' for all members and {kind:'region_area',featureId:'id'} for its area. " +
    "On a feature failure, details.issue.choices contains repair operations to append to the same edit for a new preview. " +
    "Use set_dimension with id, field and optional instance from cad_trace.dimensions. A number or {parameter} overrides that scope, null restores inheritance. " +
    "Execute shared commands atomically. Supply operations for modeling OR requests for queries and exports (optional candidate runId). Use set_parameter with a number or {expression:'width / 2'}. Command bounds still apply. set_parameter accepts unit and properties. Patch direct or parametric objects with {op:'properties',object:'part:rail',properties:{material:'40Cr',code:'GR-01'}}. Use an id from cad_document.objects or a graph key. Null clears a field. Topology inputs support {ref,kind,derivedFrom:source} or newSince:source; source is a feature or topology reference. An array instance may be addressed by object UID instead of item index. Example operations: [{op:'upsert',id:'rim',name:'Rim',command:'sketch.circle',inputs:{radius:8}},{op:'upsert',id:'boss',name:'Boss',command:'part.extrude',inputs:{profile:'@rim',height:4}}]. Features reference earlier objects, @base references the pinned input model. New features become active unless inserted before another. Use activate to change output. Suppress blocks dependents. Use repair with id, field and value to replace a failed reference. Use component to create or rename a group, assign to move a feature, roll with id to pause after a feature and insert there, roll without id to resume. Include summary for writes. Use commit:false for a candidate, cad_commit to publish. Example requests: [{command:'measure.volume',inputs:{body:'@boss'}}].",
    schema({ ...readTarget, ...buildOptions, operations: featureOperationsSchema, requests: requestsSchema, summary }, ["modelFile", "expectedRevision"]),
    call("execute"),
  );
  register(
    "cad_measurement_types",
    "Discover measurements used by cad_measure and cad_check. Omit kind to list their meanings, or specify kind to get its exact JSON Schema, selection rules and any example.",
    schema({ kind: string }, []),
    (_project, args) => readMeasurementTypes(args),
  );
  register(
    "cad_measure",
    "Measure exact model geometry without mutation. Use cad_measurement_types for an unfamiliar kind. Use coordinate with at:bbox_center for a bounding-box midpoint or at:min or at:max for a signed bound, size for overall extents, and distance for minimum 3D gaps. Each from/to/entity selector must resolve to one shape.",
    schema({ ...readTarget, measurements: measurementsSchema }, ["modelFile", "expectedRevision", "measurements"]),
    call("measure"),
  );
  register(
    "cad_inspect",
    "Recompute saved engineering checks on the exact model or candidate runId without saving. Use cad_execute set_check with an ID, basis and measurement to store requirements. Read inspection.summary and inspect check:<id> with cad_graph. Optional pairs report separate contact, clearance and overlap results.",
    schema({ ...readTarget, pairs: motionFields.pairs, tolerance: motionFields.tolerance }, ["modelFile", "expectedRevision"]),
    call("inspect"),
  );
  register(
    "cad_check",
    "Check measurements against targets and tolerances or bounds. Uses the same measurement kinds as cad_measure. Use cad_measurement_types to look up required fields and selector examples.",
    schema({ ...readTarget, checks: checksSchema }, ["modelFile", "expectedRevision", "checks"]),
    call("check"),
  );
  register(
    "cad_compare",
    "Inspect material changes within one model from a saved baseRevision to a targetRevision or pending runId. Supply exactly one of targetRevision and runId. Reports volume (mm3) and world-space bounds (mm) of material added and removed, null for empty. For assemblies changedParts and unresolvedParts report member results by ID independently of the union. Mode members indicates only member differences and metrics are available. Mode metrics indicates metrics only.",
    schema({ modelFile, baseRevision: savedRevision, targetRevision: savedRevision, runId: string }, ["modelFile", "baseRevision"]),
    call("compare_geometry"),
  );
  register(
    "cad_render",
    "Take separate PNGs of an exact model for visual inspection. Use views for several distinct views in the desired order, or view for one. If omitted, take one isometric view. Requires an image-capable model route and the design open in the MiniCAD workbench. Use modelFile and expectedRevision from cad_read_project. For an unpublished candidate, add its runId and use its base revision as expectedRevision. Use cad_query, cad_measure and cad_check for exact verification.",
    schema({ ...readTarget, view: renderView, views: { type: "array", items: renderView, minItems: 1, maxItems: renderView.enum.length } }, ["modelFile", "expectedRevision"]),
    async (project, { view, views, ...target }, signal, { agent }) => {
      if (view !== undefined && views !== undefined)
        throw new Error("Specify view or views for a model photo.");
      const requestedViews = views ?? [view ?? "isometric"];
      if (new Set(requestedViews).size !== requestedViews.length)
        throw new Error("Each requested view must be distinct.");
      const attachments = ctx.get("attachments");
      const llm = ctx.get("llm");
      const route = agent.session.requestHeader()?.config;
      const provider = route?.provider ?? agent.options.provider;
      const model = route?.model ?? agent.options.model;
      if (!attachments || !llm || !provider || !model)
        throw new Error("Taking a model photo requires a DSH attachment service and an active model route.");
      const { inputModalities = [] } = await llm.resolveModelInfo(provider, model, signal);
      if (!inputModalities.includes("image"))
        throw new Error(`Model "${model}" does not declare image input. Use an image-capable model to inspect photos.`);
      const limits = attachments.imageLimits;
      if (requestedViews.length > limits.maxImagesPerMessage)
        throw new Error(`DSH allows up to ${limits.maxImagesPerMessage} images per result. Request fewer views.`);
      const { photos, ...modelVersion } = await ctx.minicad.render(project.id, { ...target, views: requestedViews }, limits, signal);
      signal?.throwIfAborted();
      const stem = `${modelVersion.modelFile.split("/").at(-1).slice(0, -4)}-${modelVersion.revision}`;
      const refs = await attachments.saveImages(photos.map(({ view, data }) => ({
        data, mediaType: "image/png", name: `${stem}-${view}.png`,
      })));
      const images = photos.map(({ view }, index) => ({ view, attachment: refs[index] }));
      return images.length === 1 ? { ...modelVersion, ...images[0] } : { ...modelVersion, images };
    },
    {
      schema: resultSchema,
      render: (_args, { attachment, images, ...modelVersion }) => [
        { type: "text", text: JSON.stringify(modelVersion) },
        ...(images ? images.flatMap(({ view, attachment }) => [
          { type: "text", text: `View: ${view}` },
          { type: "image", attachment },
        ]) : [{ type: "image", attachment }]),
      ],
    },
  );
  register(
    "cad_inspect_sheet_metal",
    "Unfold one exact sheet metal solid read-only. Returns flat blank length, width, thickness and internal cutout count, plus each bend's angle, inside radius, length, K-factor, allowance, direction and bend line in flat XY coordinates. Dimensions use mm and angles use degrees. Supply the member ID for an assembly. Supports candidate runId; omit kFactor to use the model's bend data or the installed SMLib default.",
    schema({
      ...readTarget,
      part: { ...string, description: "Assembly member ID from cad_query with kind:parts." },
      kFactor: { type: "number", minimum: 0, maximum: 1, description: "Optional common K-factor for computing the flat pattern." },
    }, ["modelFile", "expectedRevision"]),
    call("inspect_sheet_metal"),
  );
  register(
    "cad_api",
    "Read installed JavaScript API declarations. Use topic:workspace for cad_program methods such as Workspace.readPanel and Workspace.edit, topic:minicad for the cad_build context including assembly, Assembly.part, current, edit, checkpoint, readModel and log, or an SMLib topic for kernel symbols.",
    schema(
      {
        topic: {
          type: "string",
          enum: apiTopics,
        },
        symbol: string,
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: 12000 },
      },
      ["topic"],
    ),
    (_project, args, signal) => dispatch("api", args, signal),
  );
  register(
    "cad_import",
    "For a refreshable STEP or native .sc source with downstream features, use cad_execute with files.stepImport or files.solidcraft. " +
    "Import an exact SMP, SMB or STEP file into a model snapshot. Existing geometry is replaced only in the explicitly targeted model. Does not require source. Names must be present before publishing; use cad_build for custom naming or assembly preparation.",
    schema({ ...target, ...buildOptions, file: string, metadataFile: string, summary }, ["modelFile", "expectedRevision", "file", "summary"]),
    call("import"),
  );
  register(
    "cad_handoff",
    "Review a saved revision for delivery or issue it with an explicit approval note. checks defaults to all saved IDs. reports lists required report IDs from cad_read_project, including earlier boundary studies. drawings lists required sheet IDs. Read issues before issuing. Issue stores the manifest, selected SVGs and verified STEP in the project ZIP.",
    schema({ ...target, ...handoffSchema.properties }, ["modelFile", "expectedRevision", "action"]), call("handoff"),
  );
  register(
    "cad_export",
    "Use svg with drawingId from cad_document.drawings for one associated hole sheet. Create or refresh with cad_execute {op:'set_drawing',id,title,part} (part required for an assembly). Inspect missing, unresolved and unsupported before delivery. " +
    "With featureId, export the archived external feature in sc or step format before local features. Omit featureId for the finished design. " +
    "Export a saved revision. STEP and STL omit parts marked reference:true by default. Use scope:'all' to include them or part to export one member. Inspect report for the actual selection and readback. zip archives one revision. project packages all saved models, history, references and resources from the current head for reopening in another folder.",
    schema({
      modelFile,
      featureId: string,
      drawingId: string,
      language: { type: "string", enum: ["zh", "en"] },
      part: string,
      scope: { type: "string", enum: ["product", "all"] },
      revision: savedRevision,
      format: {
        type: "string",
        enum: ["step", "sc", "stl", "smp", "smb", "zip", "project", "svg"],
      },
    }, ["modelFile", "revision", "format"]),
    async (project, args, signal) => {
      const { name, revision, path, modelFile, report } = await dispatch(
        "export",
        { ...args, projectId: project.id },
        signal,
      );
      return {
        name,
        revision,
        path,
        modelFile,
        report,
        downloadUrl: `/api/minicad/download?${new URLSearchParams({ projectId: project.id, modelFile, revision, format: args.format,
          ...(args.featureId ? { featureId: args.featureId } : {}), ...(args.part ? { part: args.part } : {}), ...(args.scope ? { scope: args.scope } : {}) })}`,
        note: "File saved. Report the returned filename and path as plain text or inline code, and use the native directory button at the top right of the workbench to find it. Include file or download links only when explicitly requested by the user.",
      };
    },
  );
  register(
    "cad_motion",
    "Sample a revolute or slider joint at intervals+1 absolute positions (deg or mm). Read-only on a saved revision or candidate runId. For assembly.compose, owner is the definition and all its uses move. By default check all pairs with relative motion including reference parts. Reports sampled minimum, first interfering sample, worst sample per pair and critical pair per sample. Decrease step size to check narrower events.",
    schema({ ...readTarget, ...motionFields }, ["modelFile", "expectedRevision", ...motionRequired]), call("motion"),
  );
  register(
    "cad_fit",
    "Measure clearance and interference between assembly part IDs. Reports minimum distance (mm), overlap volume (mm3), and contact/separated/interference. Read-only. Supply runId to check an unpublished candidate.",
    schema({ ...readTarget, pairs: { type: "array", minItems: 1, maxItems: 100,
      items: schema({ from: string, to: string }) }, tolerance: { type: "number", minimum: 0 } },
      ["modelFile", "expectedRevision", "pairs"]), call("fit"),
  );
  register(
    "cad_variants",
    "Create 1–20 independent SMP models by copying the saved exact model and applying each variant's explicit operations. Keeps the original unchanged. Each output must be a new .smp path. Checks apply only to that variant. All variants are evaluated first; commits/exports are individually durable.",
    schema({ ...target, variants: { type: "array", minItems: 1, maxItems: 20,
      items: schema({ modelFile, name: string, operations: operationsSchema, parameters, checks: checksSchema }, ["modelFile", "operations"]) },
      formats: { type: "array", minItems: 1, maxItems: 4, items: { type: "string", enum: ["step", "stl", "smp", "zip"] } } },
      ["modelFile", "expectedRevision", "variants"]), call("variants"),
  );
  register(
    "cad_restore",
    "Make an existing revision current without creating a revision. The next edit branches from the selected revision.",
    schema({ ...target, revision: { type: "integer", minimum: 1 } }),
    call("restore"),
  );
  return tools;
}
