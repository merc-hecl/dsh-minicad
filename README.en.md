# MiniCAD for DeepSeek Harness

[简体中文](README.md) · [Install](#install) · [Usage](#make-your-first-part) · [Issues](https://github.com/merc-hecl/dsh-minicad/issues)

**Design parametric mechanical parts and assemblies with the same CAD commands as your agent.**

Create geometry, edit features and export files directly in the workbench. Give the DSH agent dimensions or a reference drawing to continue working on the same design.

**AI coding disclosure:** 100% of this project's code was written by AI.

![MiniCAD workbench with independent parts, design conversations and the canvas composer](docs/images/workbench.png)

*Workbench overview: inspect independent parts and request changes on the same canvas.*

## What you can do

- **CAD commands** — Search and run part, sketch, curve, surface, sheet metal, deformation, selection, measurement, mold, picture and file commands covering the 213 examples in the [SMLibPy catalog](https://smlibpy.classcad.ch/).
- **Constrained sketches** — Draw XY profiles and paths, bind dimensions to parameters and formulas, drag underconstrained points and inspect degrees of freedom, redundancies and conflicts.
- **Holes and patterns** — Create through, blind, counterbored and countersunk holes. Trace a face or edge to its dimensions, edit one instance or a group, and restore inheritance.
- **Solids and surfaces** — Shell, rib, thicken, sweep and loft. Pick a face or edge to edit wall thickness, bend radii, paths and section dimensions.
- **Assemblies and bills of materials** — Reuse parts and subassemblies, place instances, make independent edits, replace components and count parts by number.
- **Mates and motion** — Constrain instances with faces or local frames, inspect remaining degrees of freedom and check clearance, contact and interference along revolute and slider travel.
- **Model through conversation** — Create and revise exact solids from natural language or reference drawings, including sheet metal bends and flat pattern checks, independent parts, and part or face colors.
- **Collaborative edits** — Select a part, face or edge to request a change or edit the related dimensions directly. You and the agent share geometry references, parameters, formulas and design revisions.
- **Multi-object design** — Organize solids, surfaces, curves, sketches and datums into components. The workbench and each agent session have separate active models, selections, visibility and edit contexts. Snap to geometry, move and rotate objects on the canvas.
- **Parametric design** — Rebuild dependent features, trace faces and edges, inspect region changes and repair geometry references. Undo and redo edits, roll back to insert features, suppress or reorder features and switch outputs.
- **Engineering workspaces** — Fork a revision, inspect part properties and dependencies, evaluate parameter batches and compare revisions within a workspace.
- **External parts** — Edit native SolidCraft parameters, add local features and check planes, bore locations and downstream references when replacing a STEP file.
- **Inspect and measure** — Solid, wireframe and transparent display, part visibility, sections and exploded views. Measure faces, edges and distances, reference selected geometry in requests, and check part clearance or interference.
- **Review revisions and processes** — Branch, switch and restore revisions in the version tree. Review modeling steps and geometry differences.
- **Manage designs and conversations** — Share a design across conversations and read their history; save an independent copy or generate model variants.
- **Track engineering checks** — Remeasure dimensions, clearance and interference across revisions. Identify failed requirements and save parameter studies.
- **Create associative drawings** — Generate one hole sheet per drawing, update positions and diameters, and locate missing annotations or lost references.
- **Deliver models** — Separate production and reference parts, read STEP and STL files back, and package editable projects. MiniCAD also supports SMP, SMB, USD, DXF, BREP, GLB, OBJ, SVG and external CAD applications.

| Parameter controls | Geometry measurements |
| --- | --- |
| ![Parameter panel for plate thickness, hole diameters, spacing and color](docs/images/parameters.png) | ![Selected plate face with its area and area centroid](docs/images/measurement.png) |
| Adjust plate thickness, hole diameters, part spacing and color. | Select geometry, inspect measurements and reference it in a request. |

| Revision branches | Geometry comparison |
| --- | --- |
| ![Version tree showing model history and branches](docs/images/version-library.png) | ![Added and removed volume between two model revisions](docs/images/version-diff.png) |
| Browse branches, preview revisions and restore earlier models. | Green shows added volume; red shows removed volume. |

## Install

Targets **DSH 0.4.0-rc.2**. Uses your existing DSH model configuration without a separate API key.

**Desktop**

1. In DSH, open **Plugins → Add plugin**.
2. Enter `dsh-minicad`, click **Install** and enable it.
3. Restart if prompted, then open **MiniCAD** from the sidebar.

[Latest release (offline package and release notes)](https://github.com/merc-hecl/dsh-minicad/releases/latest)

For offline installation, fully extract the release package, keep its `node_modules`, and enter `link:/absolute/path/to/package` in **Add plugin**, such as `link:C:/MiniCAD/package` on Windows. Prebuilt packages need no dependency installation or build.

**Web** (Node.js `^24.22.3 || >=26.13.1` and pnpm)

If pnpm is missing, run `npm install -g pnpm` first. Install from npm, then restart DSH:

```sh
npx @deepseek-ai/dsh@0.4.0-rc.2 plugin --profile web add dsh-minicad -w
```

For an offline package, replace `dsh-minicad` with `link:/absolute/path/to/package`. If the same version is installed globally, use `dsh` in place of `npx @deepseek-ai/dsh@0.4.0-rc.2`.

**Update and uninstall**

For a Desktop npm installation, uninstall through **Plugins** and reinstall by package name. For offline packages, extract to a new directory and switch the plugin path. On Web, replace `add` in the installation command with `update` or `remove`. Restart DSH afterward; uninstalling the plugin does not delete design files.

## Make your first part

1. **Pick a folder** — Open or create a design in MiniCAD.
2. **Describe it** — Specify dimensions and features, or attach a drawing.
3. **Review it** — Enable **Select** to measure geometry. Use **More → Compare versions** to inspect geometry changes. Choose production parts and file formats in **More → Export and handoff**.

> Make an 80 × 50 × 6 mm base plate with a 5 mm through hole at each corner. Each hole center is 8 mm from both adjacent edges.

The canvas opens in navigation mode. Enable **Select** to pick a part, then click a face or edge on that part. Shift-click to pick a face or edge directly. For repeated picks, enable **Pick faces and edges directly** on the selection bar. Hover over or select a face or edge to see its ID. Click ×, click empty space or press Esc to clear the selection. Press Esc again to exit selection mode.

Choose **Add to chat** to insert the selection into the draft. To attach a note to a face or edge, choose **More → Annotate** on the selection bar. Enter a request such as “Enlarge this hole to 6 mm and keep its center fixed” and send it. If the reference expires, load the latest revision and select the geometry again.

Open **More → Parameters and formulas → New parameter**, enter `width` and `80`, and click **Apply**. Press Ctrl+K or open **More → CAD commands** and choose **Sketch → Rectangle**. Bind the width to that parameter, set height to 50 and click **Apply**. Choose **Part → Extrude**, select the rectangle and enter a height of 6. Open **More → Modeling history → Features and components** to edit a feature, inspect its dependencies or switch outputs. Lengths use millimeters and angles use degrees. Separate coordinates with commas, points with semicolons and grid rows with `|`.

Commands that accept geometry enable picking. Pick edges or faces and choose **Use selection** in the corresponding field. Save selection commands such as **Parallel** as features to reuse them later. Queries and file generation leave revision history unchanged. Place import files under `resources/` in the design folder. Generated files go to `exports/`.

Select, hide or isolate objects in the **Parts tree**. Hold Ctrl to select multiple edges or faces. Select edges and open **Fillet** to fill in the body and edges. In **Translate** or **Rotate**, drag an axis handle and hold Shift for 1 mm or 15° increments. Live previews are temporary. Click **Apply** to save a revision.

Select a feature in **More → Modeling history** and click **Roll back here** to insert features after that point. Click **Resume steps** to rebuild the remaining features. Use the toolbar buttons or Ctrl+Z and Ctrl+Y to undo and redo changes. Saving a change after undo creates a branch. The previous branch stays in the version library. The active object supplies command inputs. **Set output** determines which geometry is saved and opened in external CAD applications.

While an agent models, you can select, measure, preview, edit and switch models on the canvas. Intermediate steps remain in the process history. An idle canvas updates when a new revision is saved. During editing or selection, the canvas retains the current revision until you choose **Load v…** or finish the interaction. When two edits start at the same revision, the first save succeeds. A later save returns a revision conflict. Reload the latest revision before editing again.

Select a revision in Version history and choose **Fork workspace**. Switch workspaces from the workspace menu in Version history. Each workspace keeps its own model, revision history, part visibility and selection. The parts tree, modeling commands, parameters, measurements, undo and redo operate only on the current workspace. Once it has at least two revisions, **Compare versions** lets you choose a base and target from its history.

Workspaces in a design share conversations and message drafts. Geometry references in drafts remain tied to their original workspace. Switch back to send them or remove them and select geometry in the current workspace. Agents and scripts specify the model file to edit in each workspace. Archiving retains files and history. Select an archived workspace to reopen it.

In **More → Parameters and formulas**, select a parameter to see its value, command input limits and associated objects, or to edit its unit. Open **Derived parameters** to edit expressions. **Dependencies and trials** shows the impact of a parameter change. For an independent parameter on a solid, enter values separated by spaces or commas. **Evaluate batch** shows volume and acceptance results. Each case starts from the same revision and leaves history unchanged. Enter a report name and choose **Evaluate and save** to keep inputs, readings, failed criteria and calculation errors as JSON and CSV under `records/reports`.

The **Parts tree** groups output objects by component. Search by name, code or material. Choose **More → Object properties** next to a part to rename it or inspect related features and parameters. Edit code and material here for individual objects, or in **Assembly and BOM** for shared definitions. Choose **Restore visibility** to return to the default view. Both direct and parametric models store properties by object ID. Assembly members keep their properties when reordered.

The DSH sidebar lists MiniCAD designs and regular projects separately, even when they share a folder. Each keeps its own conversations. Right-click a design to rename it or remove it from the list.

Use the design library at the top left to switch folders and conversations. Select a parametric part and click its name on the selection bar to see its material, center and related dimensions. Select a bore wall to see the diameter, axial span and axis. Ctrl-select faces or edges on two parts and choose **… → Fit check** to inspect their clearance, interference and assembly relationships.

Select a face or edge on a parametric part and click its name to see related features. When the source is unique, **Adjust dimensions** prioritizes the dimensions driving the selection. Choose **All dimensions** to see the full set. Enter values or drag sliders in the panel to update the draft. Preview is on by default. Expand **Preview** to inspect the results. **Apply** saves a single revision. Resetting or closing the panel discards pending edits. If a reference fails and candidates are available, use **Preview repair** in **CAD commands** and choose **Apply repair** to save.

For repeated changes, ask the agent to make a parametric plate with hole positions driven by its dimensions. Then ask to increase the length to 100 mm while keeping the 8 mm edge offsets, or request panel controls for length and offset. Each revision saves the formulas, profiles and features. For an existing standalone part, the agent can keep the current solid as a base and add parametric features on top.

Each new user request starts with the model selected in the workbench at that time. Use `cad_select_model` to change the session target and `cad_set_context` to adjust its selection, visibility and editing position. To read the user’s selection on a specific model, call `cad_context` with `workbench: true`.

A whole-part reference contains an `objectId` from `cad_document`. Pass a face or edge `reference` to `cad_trace` or `workspace.trace(reference, runId)` for its owner, source features and independent parameters. Include `runId` for candidates. The status distinguishes a resolved source from multiple possible sources (`ambiguous`), a missing match (`unresolved`) or geometry without a feature history (`untracked`).

For a parameter root, `cad_graph` returns the IDs of parts using that parameter in `dependentParts`. Trial results include `review.parts` for changes to size, center, volume or face count, as well as additions and removals. Use `cad_compare` to inspect material changes between revisions or from a saved revision to a trial within the same model. If the overall Boolean operation fails, `changedParts` retains successful member comparisons and `unresolvedParts` lists members that could not be compared.

Agents can use `cad_read_project` to find each model file and its current revision. Call `cad_read_panel` with `modelFile` and the corresponding `expectedRevision` to read the published panel, values, bindings and checks. Pass the panel’s `id` as `panelId`, the complete updated `values` and the same target to `cad_preview_panel` for a trial or `cad_apply_panel` to save. Use the trial’s `runId` to measure, compare, fork or commit the candidate.

In `cad_program`, use `workspace.build()` to create a model, `importModel()` to import a file and `open(modelFile)` to access another model. The workspace provides `readPanel()`, `previewPanel()` and `applyPanel()`. Continue editing with the new workspace returned by a saved edit. Query `cad_api` with the `workspace` topic for method signatures and `cad_feature_operations` for feature and object property schemas.

The `objects` returned by `cad_document` and `workspace.document()` include stable IDs, properties, feature IDs and parameter IDs. Use `cad_execute` or `workspace.edit()` with `{op:"properties", object:"part:rail", properties:{code:"GR-01", material:"40Cr"}}` to update the part with ID `rail`. Omitted fields retain their values. Set an individual field to `null` to clear its override.

Standalone Node.js scripts can import `withWorkspace` from `dsh-minicad/workspace` and call `withWorkspace({ projectId, modelFile }, async workspace => { ... })` on a registered design. Use the `id` returned by `cad_read_project` as `projectId`. For custom storage, include the plugin’s configured `dataDir` in the first argument. Scripts and DSH instances using the same storage directory share the file commit lock and revision checks.

The plugin runs up to two background computations in parallel by default. Set `concurrency` to an integer from 1 to 16 in the plugin configuration to adjust this limit. Workbench operations and live previews have separate queues. Stopping a session cancels only its jobs.

Double-click the canvas to open the composer. Reading PDF drawings depends on available PDF tools and an image-capable model in DSH.

With the design open in the MiniCAD workbench and an image-capable model selected, ask the agent to photograph the saved model or a candidate. A request defaults to a single isometric view. It can include any combination of isometric, front, top, and right views, with a separate image per view. You can keep using the workbench while the images are captured. The kernel measures dimensions and checks tolerances.

When checking drawing dimensions, specify the quantity you want, such as the Z elevation of a mounting face, the X coordinate of a bracket's bounding-box center, or the axis distance between two parallel bores. The agent can look up the measurement and its inputs, then check the relevant geometry.

For an existing part, tell the agent what to change and what to preserve. For example, “Enlarge the two mounting holes to Ø6 and keep the hole spacing and plate thickness.” The agent can run a trial, inspect material changes and affected parts, and check all three dimensions. Scripts can inspect the trial with `workspace.compareTrial(runId)` or review revisions of the same model with `workspace.compareRevision(revision)`.

For saved direct models, use `cad_edit_relationships` to define fixed, revolute or slider joints. For example, ask the agent to join an upper arm to its base about the axis on the drawing and preview a 30° shoulder angle. Downstream parts move with the joint. Restoring a revision restores both relationships and geometry. After a direct edit to connected geometry, use `cad_relationships` to inspect and rebind affected relationships.

Independent numeric parameters are adjustable directly. When an agent publishes a panel, a single control can drive multiple parameters. The slider range only affects dragging. You can enter values outside that range. Applying edits enforces command input rules and any checks specified by the panel. Other models can use published controls for dimensions, colors or joint angles.

## Create holes and edit patterns

Search CAD commands for **Drill** and select the target body. Place the hole on the top XY plane, a planar face or a datum plane. Top placement uses world X and Y zero at the top of the body. Face placement starts at the face center. Offsets follow the local X and Y axes. Drilling proceeds along negative local Z. Omit depth for a through hole or measure blind depth from the entry surface. A counterbore takes a diameter and depth. A countersink takes an opening diameter and included angle.

Select a hole wall or circular rim and open **Adjust dimensions**. You can also reference the selection in chat and ask the agent to enlarge that hole to Ø6 while keeping the others unchanged.

- **This hole** or **Instance** changes only the specified dimension of the selected member. Other dimensions still follow the group.
- **Group** affects members that inherit the edited dimension. **Parameters** changes shared inputs and rebuilds dependent formulas and features. Use **Feature** for a single feature.
- **Inherit** takes the current value from the parent. An instance can rejoin its group, and the group can follow the source feature again. Preview the edit and apply it to save a revision.

Use `part.drill` for one hole and `part.drillGrid`, `part.drillPolar`, `part.drillHex` or `part.drillLocations` for layouts. Ordinary solid patterns also expose numeric dimensions of their seed feature. A side wall extruded from a constrained sketch can be traced to its curve and dimensions. Members of an acyclic equal-length or equal-diameter group with a single driving dimension can be edited independently.

Read `dimensions` from `cad_trace` or `workspace.trace(reference)`. Preview a `set_dimension` operation with `cad_execute` and `commit: false` or with `workspace.trial(operations)`, using the returned `id`, `field` and `instance`. Omit `instance` for a group or a single feature. Supply a number or `{parameter}` to override a dimension, or `null` to restore inheritance. Use the units of the returned field, distinguishing `diameter` from `radius`. Change shared inputs with `set_parameter`.

Features keep original `inputs` alongside `overrides`. Pattern edits follow member IDs. Restore inheritance before removing a member with overrides. If a trace is ambiguous, select a face or edge with a unique source.

## Edit walls, transitions and profiles

Select a face or edge of the current output and open **Adjust dimensions**. Values are grouped by source feature. A sweep can expose separate bend and section radii. A thickened surface can expose both the thickness and the dimensions of its generating profile. Preview and apply the edits, then pick again to continue. Standalone sketches, paths and surfaces also support tracing.

- **Shell** preserves the exterior by default. Enable **Outward** to grow the walls outside. Choose automatic, sharp or round corners. For **Shell with custom walls**, choose separate faces for openings and local wall thickness.
- **Rib** extrudes an open path along a direction and adds material on both sides of the resulting surface. Enter the height and total thickness. The rib must join the target solid and add material.
- **Sweep** accepts an up direction, twist angle and end scale. Scale changes linearly from 1 to the specified value. A closed path requires equal start and end scales. Translational sweep keeps the section orientation fixed.
- **Loft** follows the section list. Use the arrows to reorder sections. A ruled loft connects sections with straight spans. For smooth transitions, set start and end tangents. A closed loft needs at least three sections.

Agents and scripts can query `cad_command_schema` for `part.shell`, `part.shellWalls`, `part.rib`, `part.sweep`, `surface.sweptCurve`, `part.loft` and `surface.loftedCurves`. Use the feature `id` and `field` from `cad_trace` to distinguish dimensions with the same name. If a rebuild fails, call `cad_validate` with `diagnose: true`. Inspect the field and list position in `issue.input` or the relevant inputs in `issue.fields`, correct them and preview again.

## Build and revise an assembly

Open **Assembly and BOM** and choose **New assembly**. An existing single-part feature can serve as a definition. For a base model or a multi-body STEP file, first use **Define part** to extract a body. Use **Add instance** to place a definition or subassembly repeatedly. Each instance rotates about the origin in X, Y, Z order, then translates in the parent frame. Use degrees and millimeters.

- **Edit a shared part**. Expand an instance to see its definition, part number, material and use count. Editing a definition rebuilds every instance that uses it. Pick a face or edge and open **Adjust dimensions** to see the use count. Preview lists the affected paths.
- **Edit a single occurrence**. Enter a new part number, preview the independent copy and apply it. An independent part has its own feature history, parameters, expressions and external snapshots. An independent subassembly still shares its children. For a nested edit, make the repeated parent on the target branch independent first, then detach the child as needed.
- **Replace a component**. Choose a replacement defined earlier than the parent assembly. Preview preserves the slot path and placement. The replacement has a new geometry identity. To refresh an external definition, open the import feature under **External source** and review the affected instances.
- **Check quantities**. The part number defaults to the definition ID. Distinct definitions in the current assembly require distinct numbers. The bill of materials expands subassemblies and counts leaf parts. Reference parts remain visible in the tree and are excluded from the bill and default manufacturing exports. An assembly can contain up to 100 leaf parts.

Agents and scripts create assemblies with `assembly.compose`. The following operations use an existing single-part feature named `pin`. Member IDs are unique within each parent. Use a plain definition ID for `ref`.

```json
[
  {"op":"properties","object":"feature:pin","properties":{"code":"P-01"}},
  {"op":"upsert","id":"pair","name":"Pin pair","command":"assembly.compose","inputs":{"members":[
    {"id":"left","ref":"pin","translation":[-30,0,0]},
    {"id":"right","ref":"pin","translation":[30,0,0]}
  ]}}
]
```

Read `assembly.definitions`, `assembly.instances` and `assembly.bom` from `cad_document` or `workspace.document()`. Use `cad_trace` to inspect the picked `occurrence` and its other uses. Preview `{"op":"make_independent","id":"pair","member":"right","newId":"pin2","code":"P-02"}` to edit the right pin independently. Use `{"op":"replace_member","id":"pair","member":"right","ref":"pin"}` to restore the shared part. Check `review.assembly.changes` and `review.assembly.bom` before committing.

## Check mates and motion

In **Assembly and BOM → Mates and motion**, select the owning assembly and choose **New mate**. Fix a member to the assembly frame. Ctrl-select faces on two instances in order or enter local origins and directions. Preview and apply the mate. Expand a member in the tree to inspect its remaining translations and rotations relative to its parent. Directions are shown in world coordinates. An ungrounded instance with no parent retains six degrees of freedom.

| Mate | Placement |
|---|---|
| Flush, offset | The normals oppose each other by default. Flush sets zero plane separation. Offset sets signed distance in mm along the base normal. |
| Coaxial, align, angle | Make axes coincident, align directions or specify the angle between directions. Flip reverses the follower direction. |
| Fixed | Maintain placement relative to the assembly frame or parent member. |
| Revolute, slider | Rotate about or translate along the base axis from the initial placement. Optional limits use degrees or millimeters. |

Combine geometric mates to one parent per child, or assign one fixed, revolute or slider joint. Arrange members as a tree. Preview identifies conflicts, cycles, exceeded limits and invalid datums. Pick replacement faces for lost references. Editing an assembly definition rebuilds every use.

Select an existing revolute or slider joint, enter the start, end and interval count, then choose **Check travel**. MiniCAD checks each interval boundary once, including both endpoints. The result shows the sampled minimum distance, first interfering position and peak overlap volume. Drag the slider to inspect the critical pair and measurements at each sample, then click **Preview pose** to inspect it on the canvas. Increase the interval count or narrow the range to check for brief interference between samples. Checking keeps the saved revision intact.

Use `cad_execute` or `workspace.edit()` to build two instances and check a sliding part passing through another part.

```json
[
  {"op":"upsert","id":"piece","name":"Block","command":"part.box","inputs":{"length":8,"width":6,"height":4}},
  {"op":"upsert","id":"stage","name":"Assembly","command":"assembly.compose","inputs":{"members":[
    {"id":"stop","ref":"piece","translation":[12,0,0]},
    {"id":"slide","ref":"piece"}
  ],"mates":[
    {"id":"anchor","kind":"fixed","child":"stop"},
    {"id":"travel","kind":"slider","parent":"stop","child":"slide","base":{"origin":[0,0,0],"axis":[1,0,0]},"value":0,"limits":{"min":0,"max":24}}
  ]}}
]
```

Pass this range to `workspace.motion()` or add `modelFile` and `expectedRevision` for `cad_motion`. An optional `runId` selects a trial. Checks include all pairs with relative motion, including reference parts. Supply `pairs` with specific part IDs to narrow the scope.

```json
{"owner":"stage","mateId":"travel","from":0,"to":24,"intervals":6}
```

Contact occurs at 4 mm. The first interfering sample is at 8 mm. The overlap reaches 192 mm³ at 12 mm. Preview the first interfering pose with `{"op":"set_pose","id":"stage","mateId":"travel","value":8}`. Use `cad_fit` for static clearance and interference volume. Read `mates`, `mobility` and `dof` under `cad_document.assembly`. Use `set_mate` to define or rebind a mate and `remove_mate` to delete one. A face datum such as `{"face":0}` uses a zero-based face index local to the part. For a nested part, add its relative instance `path`. Mate values can bind to parameters.

## Reference faces and edges

Picking a face or edge binds a single entity by default. Fields that accept multiple items also offer **Entire region** or **All related edges**. A region includes every piece that descends from the original face after a split. When a single reference splits, merges, disappears or has multiple matches, use the candidate centers and areas or lengths to reselect it. A merge with another source requires confirmation of the new extent.

To reuse faces, open **CAD commands → Select → Face region**, specify the body, faces and scope, then choose **Save selection**. In **Face colors**, choose **All** for that selection. In **Checks and feedback**, select **Region area** or **Total edge length**, then specify the region and limits. Each check measures the geometry at its feature in the history. Suppressing the feature marks the check **Needs review**. Pick a resulting face to see counts and totals under **Related regions**.

Agents and scripts can supply `{ref:"cut",kind:"faces",index:0,scope:"region"}` to a field that accepts multiple faces. The zero-based index establishes the first binding. Rebuilds use the source feature, instance and geometry. Indexed references default to `"single"`. To save a `select.region` feature, supply the target `body` and its `faces`. If the feature ID is `contact`, pass `"@contact"` to use all its faces and `{kind:"region_area",featureId:"contact"}` to measure their combined area. Use `region_length` for edges. To measure a recorded feature input, set `path` to the topology node’s `trace.path` from `cad_graph`.

`cad_trace` lists related selections in `regions`. Trial results include count and scope changes in `review.topology`. In `cad_validate` diagnostics, `issue.topology.reason` distinguishes `split`, `merged`, `missing` and `ambiguous` references.

## Repair feature dependencies

Open **Dependencies** in the feature history to see upstream features, parameters and downstream features. When suppressing an upstream feature, the preview lists blocked features and their direct blockers. Resuming it rebuilds its dependents.

The workbench keeps the draft when a rebuild fails. Depending on the failed input, you can replace a source, face, edge or pattern member, move a feature, restore a parameter or correct a dimension. When shrinking a pattern, release the removed member’s overrides or transfer them to a retained member. The transfer list excludes members that already override any of those dimensions.

Select **Preview repair** to check the result. If another dependency fails, continue with that repair. **Apply repair** saves the original edits and repairs in a single revision. To drive an independent dimension with a parameter, select **Instance** or **Group** under **Adjust dimensions**, then choose **Bind parameter**.

Agents can inspect `inputs` on dependency edges with `cad_graph` and pass `diagnose: true` with the proposed `operations` to `cad_validate`. Scripts can call `workspace.diagnose(operations)`. On dependency or rebuild failure, `issue` identifies the input, relevant upstream edits, affected features and available repairs. Append the selected `issue.choices[i].operations` to the original operations and validate again before a trial and commit. Each write checks the target revision.

The optional `path` in a `repair` operation starts inside `field`. For example, `field: "edges", path: [1]` replaces the second edge while preserving the other bindings. Feature-based parameter panels also accept a `repairs` array for previews and saved edits.

## Edit a constrained sketch

1. Open **More → Constrained sketch**. Draw points, lines, rectangles, circles or arcs. For an arc, pick its center, start and end. Snap to an endpoint to join segments. Hold Alt to suspend snapping and press Esc to end a line chain. Construction curves participate in the solve and stay out of the profile.
2. Choose **Select** and click points or curves in sequence to add geometric constraints or dimensions. Fix a selected point or set the horizontal or vertical distance between two points. Click a dimension to edit its value or bind a project parameter. ΔX and ΔY use the second point minus the first.
3. Drag a free point and check the remaining degrees of freedom. Edit or remove highlighted conflicting constraints. Ctrl+Z and Ctrl+Y undo and redo sketch edits locally.
4. Choose **Profile** or **Path**. Closed profiles use even-odd fill for nested boundaries. For a new profile, enter a height and choose **Save and extrude** to create both features in one revision. You can save underconstrained sketches. To reopen a sketch, select it in **More → Modeling history** and click **Edit feature**.

Use `cad_command_schema` to inspect the `drawing` input for `sketch.constrained` and `curve.constrained`. Agents can call `cad_solve_sketch` and scripts can call `workspace.solveSketch(drawing, drag)` without saving. Omit `drag` or pass a target such as `{point: "P2", x: 20, y: 8}`. A dimension can use `{parameter: "width"}`. After an `upsert` through `cad_execute` or `workspace.edit()`, inspect `inputs.drawing` and `solution` in `featureModel.features` via `cad_document` or `workspace.document()`.

## Check and hand off a design

1. Mark surrounding objects as **Reference part** in **Object properties**. They remain in the assembly for clearance and interference checks. Select a parameter under **More → Parameters and formulas** and enter the measurement, drawing number or design decision in **Dimension source**.
2. In **More → Checks and feedback**, enter a check ID, name and basis. Set limits for size, volume, solid count or bore segment count, or check clearance and interference between two parts. Equal limits specify an exact value. Previews and saves recompute measurements. Choose **Needs attention** for deviations, unresolved references and calculation errors. Choose **Remeasure** to check the current revision again. You can save an out-of-range design. Explicit checks on panels and write commands still block invalid changes.
3. In **More → Export and handoff**, check the production parts and volume of the current model. STEP and STL exports omit reference parts by default. You can select all parts or one member. Check the dimensions, solid count or mesh closure after readback. **Revision ZIP** archives one revision. **Project ZIP** includes saved revisions of all models, workspaces, references and resources. Extract the project with its hidden directories into a new folder and open that folder from the design library. Unsaved changes, temporary trials and DSH conversations stay in the original environment.

4. Under **Handoff**, select any required reports and choose **Review requirements and STEP**. After review, enter the approval note and click **Issue handoff**. The project ZIP includes the verified STEP and a manifest under `records/handoffs` with the revision, parameters, parts, checks and source revisions of selected reports. Ordinary exports are independent.

`cad_evaluate` accepts `pairs`, `queries`, `measurements` and `requests`. Supply a `report` name to save results. Read `reports` and `handoffs` through `cad_read_project`. Call `cad_handoff` with `action: "review"`, check IDs in `checks` (all by default) and report IDs in `reports`. Once ready, call it with `action: "issue"` and an explicit `approval` note. Scripts use `workspace.evaluate` and `workspace.handoff`.

Agents can send `set_check`, `remove_check` and `feedback` through `cad_execute`. For example, `{"op":"set_check","id":"H","check":{"basis":"Drawing 01","measurement":{"kind":"size","axis":"z"},"max":35}}` sets a 35 mm maximum height. Read the saved `inspection` and `product` with `cad_document`. Remeasure the geometry with `cad_inspect` or `workspace.inspect()`. Supply `runId` for a trial. Read `inspection.summary` to find failed checks, unresolved references and calculation errors. Query `check:H` with `cad_graph` to trace its inputs. Deviation is the measured value minus the violated limit.

Pass `scope: "all"` to `cad_export` to include reference parts, or `format: "project"` to package the design. Scripts can package a project with `workspace.export("project")`.

## Create an associated hole sheet

1. Open **More → Export and handoff → New hole sheet**. For assemblies, choose a part. Enter the drawing ID and an optional title, then click **Create hole sheet**. The drawing is saved with the revision. Choose **View** to preview it and **SVG** to download it.
2. The A3 landscape sheet shows the top view. X and Y are measured from the lower left corner of the part's XY bounding box. The table lists diameter and either through status or cylindrical wall depth in millimeters. It displays up to 24 closed cylindrical walls parallel to Z. Off-axis bores and overflow require review.
3. Reopen the sheet after changing a diameter or a driving position. Question marks indicate new holes. The panel lists their coordinates and diameters and keeps the numbers of lost references. After review, choose **Update annotations** to label current holes and drop unresolved entries. Select the sheet under **Handoff** to include the reviewed SVG in the project ZIP.

Agents can use `cad_execute` with `{"op":"set_drawing","id":"D1","title":"Hole sheet"}`. Include a `part` ID for assemblies. Reuse the ID to update annotations or call `remove_drawing` to delete the sheet. Inspect `rows`, `missing`, `unresolved` and `unsupported` in `cad_document.drawings` and query dependencies from `drawing:D1` with `cad_graph`. For `cad_export`, specify a saved revision, `format: "svg"` and `drawingId: "D1"`. Scripts use `workspace.exportDrawing("D1", "en")`. Pass `drawings: ["D1"]` at handoff.

## Import and update external parts

Place files in the design's `resources/` or `references/` folder. For SolidCraft, add `solidcraft-cli` to PATH or set `solidcraftExecutable` in the DSH `minicad` configuration to its absolute path, then restart DSH. Standalone scripts can set `MINICAD_SOLIDCRAFT_CLI`. STEP imports and rebuilds from archived geometry work without SolidCraft.

1. Under **CAD commands → Files**, choose **STEP import** or **SolidCraft import**. Select a file and apply. Move faces, drill holes or add other features to the imported part. For an independent modification, fork a workspace from the saved revision.
2. Open the import feature. Editing **Native parameters** rebuilds and reopens the `.sc` in SolidCraft, then regenerates downstream features from its STEP output. Edits stay in the model revision by default. **Update original .sc on commit** verifies that the project file is unchanged before writing it on commit. Undo and restore affect the MiniCAD revision only.
3. Choose a replacement of the same format or select **Reload file** after an external edit. Expand **Preview** to check plane offsets, bore axes, diameters, axial spans and affected features. Unique body names track components across reordering. Inspect ambiguous matches and repair broken references before previewing again.
4. Under **More → Export and handoff**, the main STEP export includes local features. **External source files** provides the archived native document and STEP geometry before local features. Generated STEP headers record the source format and SHA-256 digest.

Use `cad_execute` with `upsert` and `files.solidcraft` or `files.stepImport`, passing the path in `inputs.file`. Read `featureModel.features[].external` through `cad_document`. SolidCraft user parameters are in `document.parameters`. Edit them with `{op:"update_external",id:"source",parameters:[{name:"width",expression:"72 mm"}]}` and optionally add `writeBack:true` to update the original. For replacement use `{op:"update_external",id:"source",file:"resources/revised.step"}`. Preview with `commit:false`, inspect `review.external` and publish with `cad_commit`. To extract a source file, pass `featureId` and `format` (`sc` or `step`) to `cad_export` or call `workspace.exportSource(featureId, format)`.

## Open in an external CAD application

Choose an application from the native navigation menu at the top right. MiniCAD exports the current revision as STEP and opens it in the selected application. FreeCAD remains available across platforms. Windows supports all the applications below.

| Application | DSH setting |
| --- | --- |
| FreeCAD | `freecadExecutable` |
| [CAD Assistant](https://www.opencascade.com/products/cad-assistant/) | `cadAssistantExecutable` |
| [Rhino](https://docs.mcneel.com/rhino/8/help/en-us/fileio/step_stp_import_export.htm) | `rhinoExecutable` |
| [SOLIDWORKS](https://help.solidworks.com/2026/english/SolidWorks/Sldworks/c_Step_Files.htm) | `solidworksExecutable` |
| [Autodesk Inventor](https://help.autodesk.com/cloudhelp/2026/ENU/Inventor-Help/files/GUID-7CF00AFC-D40C-4FFC-B781-338AE2476527.htm) | `inventorExecutable` |

MiniCAD detects installed applications automatically. If detection fails, set the application's absolute executable path in DSH's `minicad` configuration as shown below.

```yaml
- id: minicad
  config:
    rhinoExecutable: C:/Program Files/Rhino 8/System/Rhino.exe
```

Leave it empty for automatic detection. When using a Web configuration patch, preserve any other settings on that row. Restart DSH after changing it. External CAD edits are not written back automatically; ask the agent to import the modified file to keep them.

## Design files and boundaries

- Each design has its own folder. Its conversations share models and history while keeping separate chat contexts; **Save as** creates an independent copy.
- Back up models and history by copying the entire design folder, including `.smp`, `.mesh.stl`, `.state.json` and hidden directories. DSH stores chat history separately. **Remove** only closes the catalog entry, preserving files and conversations.
- This update changes the feature format. Previous feature histories are not migrated. To reuse geometry, import SMP or STEP into a new design. Mesh outputs use `.mesh.stl`. Material comparisons require two solid revisions.
- Do not let multiple DSH processes write to the same MiniCAD data directory.

MiniCAD supports tree assemblies and sampled motion checks. Closed-loop mechanisms, structural strength analysis and CAM are outside the current scope. Design code and workspace scripts run with your user permissions. Only run code from trusted sources. Each saved edit in a script commits separately. Later errors preserve earlier revisions.

If the entry is missing, check the plugin profile and enabled state, then restart. If the model is invisible, check graphics acceleration/WebGL and whether a model was successfully saved.

[Development, packaging and publishing](AGENTS.md#开发与打包)

[MIT](LICENSE) · [Third-party notices](NOTICE.md)
