export type Operation = { op: string; [field: string]: unknown };
export type AssemblyEdit = { op: "make_independent"; id: string; member: string; newId: string; name?: string; code: string } |
    { op: "replace_member"; id: string; member: string; ref: string } |
    { op: "set_mate"; id: string; mate: AssemblyMate } | { op: "remove_mate"; id: string; mateId: string } |
    { op: "set_pose"; id: string; mateId: string; value: MateValue };
type MateValue = number | { parameter: string };
type MateDatum = { face: number; path?: string[] } | { origin: MateValue[]; axis: MateValue[] };
export type AssemblyMate = { id: string; child: string } & (
    { kind: "fixed"; parent?: string } |
    { kind: "flush" | "align" | "coaxial"; parent: string; base: MateDatum; follower: MateDatum; flip?: boolean } |
    { kind: "offset" | "angle"; parent: string; base: MateDatum; follower: MateDatum; flip?: boolean; value: MateValue } |
    { kind: "revolute" | "slider"; parent: string; base: MateDatum; value: MateValue; limits?: { min: MateValue; max: MateValue } }
);
export type MotionRange = { owner?: string; mateId: string; from: number; to: number; intervals: number;
    pairs?: { from: string; to: string }[]; tolerance?: number };
export type MotionSample = { value: number; from: string; to: string; distance: number; interferenceVolume: number;
    relation: "contact" | "separated" | "interference" };
export type MotionResult = Omit<MotionRange, "pairs"> & { revision: number; modelFile: string; runId?: string; sampled: true;
    kind: "slider" | "revolute"; unit: "mm" | "deg"; distanceUnit: "mm"; volumeUnit: "mm3"; moved: string[];
    conflict: boolean; firstConflict?: MotionSample; minimum: MotionSample; pairs: MotionSample[]; samples: MotionSample[] };
export type AssemblyInstance = {
    path: string[]; owner: string; member: string; ref: string; name: string; code: string; material?: string;
    reference: boolean; partId?: string; placements: { translation: number[]; rotation: number[] }[];
};
export type BillItem = { id: string; code: string; name: string; material?: string; quantity: number };
export type AssemblyStructure = {
    root: string; instances: AssemblyInstance[]; bom: BillItem[];
    dof: number; mobility: { path: string[]; parent?: string[]; dof: number; translations: number[][]; rotations: number[][]; pivot?: number[] }[];
    mates: (AssemblyMate & { owner: string; path: string[] })[];
    definitions: (BillItem & { uid: string; kind: "assembly" | "part"; references: number;
        external?: Pick<ExternalSource, "id" | "file" | "format" | "sha256">[] })[];
};
export type DimensionEdit = { op: "set_dimension"; id: string; field: string; instance?: string; value: number | { parameter: string } | null };
export type ExternalEdit = { op: "update_external"; id: string } & (
    { file: string; expectedSha256?: string } | { parameters: { name: string; expression: string }[]; writeBack?: boolean }
);
export type ExternalSource = { id: string; name: string; file: string; format: "step" | "sc"; sha256: string; stepSha256: string };
export type ExternalFace = { index: number; item?: number; name?: string | null; member?: string };
export type ExternalDatum = ExternalFace & { normal: number[] } & (
    { kind: "plane"; offset: number } |
    { kind: "hole"; origin: number[]; center: number[]; diameter: number; axialSpan: number }
);
export type ExternalReview = ExternalSource & {
    previous?: ExternalSource; affected: string[]; writeBack: boolean; tolerance?: number;
    changes?: { kind: "plane" | "hole"; status: "missing" | "added" | "moved" | "changed" | "ambiguous";
        from?: ExternalDatum; to?: ExternalDatum; shift?: number; diameterDelta?: number; spanDelta?: number; axialShift?: number }[];
    unresolved?: { before: ExternalFace[]; after: ExternalFace[] };
    parameters?: {name: string; from?: string; to?: string}[];
};
export type InputRepair = { op: "repair"; id: string; field: string; path?: (string | number)[]; value: unknown };
export type TopologyReference = {
    ref: string; kind: "faces" | "edges"; item?: number; object?: string; scope?: "single" | "region";
    index?: number; selector?: object; pick?: number; derivedFrom?: string | TopologyReference; newSince?: string | TopologyReference;
};
export type TopologySource = { ref: string; command?: string; uid?: string; object?: string; instance?: string; transforms: string[]; adjacent?: TopologySource[] };
export type TopologyMember = { index: number; type: string; center: number[]; normal?: number[]; area?: number; length?: number };
export type TopologyTrace = {
    path: string; ref: string; kind: "faces" | "edges"; scope: "single" | "region"; mode: string;
    indices: number[]; members: TopologyMember[]; area?: number; length?: number; sources?: TopologySource[]; commonSource: boolean;
};
export type TopologyChange = {
    uid: string; change: "added" | "removed" | "split" | "merged" | "reselected" | "updated";
    before?: TopologyTrace; after?: TopologyTrace;
};
export type RepairChoice = {
    kind: "move" | "source" | "geometry" | "region" | "member" | "inherit" | "transfer" | "restore" | "parameter";
    count?: number; area?: number; length?: number; normal?: number[];
    name?: string; index?: number; type?: string; center?: number[]; operations: Operation[];
};
export type FeatureIssue = {
    code: string; message: { zh: string; en: string }; featureId?: string; index?: number; command?: string; name: string;
    fields?: string[]; related?: string[];
    issues?: { key: string; reason: string; type?: string; min?: number; max?: number; exclusiveMin?: number; exclusiveMax?: number; nonzero?: boolean; minItems?: number; other?: string }[];
    input?: { field: string; path: (string | number)[]; ref?: string; parameter?: string; override?: boolean; instance?: string };
    parameter?: string; instance?: string; memberIndex?: number; thickness?: number; causes: string[]; affected: { id: string; name: string }[];
    topology?: { reason: "split" | "merged" | "missing" | "ambiguous"; ref: string; kind: string; scope?: "single" | "region"; indices: number[]; sources?: TopologySource[] };
    choices: RepairChoice[]; dimensions: DimensionTrace[];
};
export type BlockedFeature = { id: string; name: string; blockedBy: string[] };
export type FeatureEdit = { id: string; name: string; field: string } & (
    { op: "set_dimension"; value: DimensionEdit["value"]; instance?: string; memberIndex?: number } |
    { op: "repair"; path?: (string | number)[]; source?: string; kind?: string; index?: number; parameter?: string }
);
export type Diagnosis = { committed: false; modelFile: string; head: number } & (
    { valid: false; issue: FeatureIssue; external?: ExternalReview[] } |
    { valid: true; output: string; review: ChangeReview; featureChanges: { rebuiltFeatureIds: string[]; reusedFeatureIds: string[]; blocked: BlockedFeature[]; edits: FeatureEdit[]; topology: TopologyChange[] } }
);
export type DimensionTrace = {
    id: string; field: string; kind: string; type: "number" | "int"; unit?: string; instance?: string;
    value: number; binding?: string; overridden: boolean; base: number; parameter?: string;
    group?: { value: number; binding?: string; overridden: boolean; inherited: number; exceptions: number };
};
export type GeometryTrace = {
    occurrence?: AssemblyInstance & { uses: string[][]; mobility: AssemblyStructure["mobility"] };
    regions?: { uid: string; featureId: string; name: string; path: string; ref: string; count: number; area?: number; length?: number }[];
    reference: string; status: "resolved" | "ambiguous" | "unresolved" | "untracked"; objectId?: string; partId?: string;
    features: { id: string; name: string; label: { zh: string; en: string }; role: string; command: string; external?: ExternalSource; parameterIds: string[]; references: Record<string, unknown> }[];
    parameterIds: string[]; independent: string[]; dimensions: DimensionTrace[];
    instance?: { featureId: string; index: number; count: number; key: string; uid: string; position: number[] };
    placement?: { origin: number[]; xDir: number[]; yDir: number[]; direction: number[] };
    sketch?: { featureId: string; curve: SketchCurve; constraints: SketchConstraint[]; fields: string[]; group?: { field: string; curves: string[] } };
};
export type Request = { command: string; inputs: Record<string, unknown> };
export type RegionMeasurement = { kind: "region_area" | "region_length"; featureId: string; path?: string };
export type Measurement = RegionMeasurement | { kind: string; [field: string]: unknown };
type CheckValue = number | { parameter: string };
export type SketchPoint = { id: string; x: number; y: number; fixed?: boolean };
export type SketchCurve = { id: string; construction?: boolean } & (
    | { kind: "line"; start: string; end: string }
    | { kind: "circle"; center: string; radius: number }
    | { kind: "arc"; center: string; start: string; end: string; clockwise?: boolean }
);
export type SketchConstraint = { id: string; refs: string[] } & (
    | { kind: "coincident" | "horizontal" | "vertical" | "onLine" | "parallel" | "perpendicular" | "symmetric" | "equal" | "tangent" }
    | { kind: "distance" | "dx" | "dy" | "x" | "y" | "radius" | "diameter"; value: CheckValue }
);
export type SketchDrawing = { points: SketchPoint[]; curves: SketchCurve[]; constraints: SketchConstraint[] };
export type SketchSolution = { dof: number; conflicts: string[]; redundant: string[] } & (
    | { status: "fully_constrained" | "underconstrained"; points: SketchPoint[]; curves: SketchCurve[] }
    | { status: "conflict" | "failed" | "degenerate" }
);
export type Check = { name?: string; basis?: string; measurement: Measurement; expected?: CheckValue; tolerance?: CheckValue; min?: CheckValue; max?: CheckValue };
export type Inspection = {
    summary: { total: number; passed: number; failed: string[]; unresolved: string[]; errors: string[]; accepted: boolean };
    items: ({ id: string; check: Check; topology?: string; count?: number; parts?: { id: string; name?: string; code?: string; path?: string[]; parameterIds?: string[] }[] } & (
        | { status: "passed" | "failed"; value: number; unit: string; min: number | null; max: number | null; deviation: number; relation?: string }
        | { status: "unresolved" | "error"; code: string; error: { zh: string; en: string } }
    ))[];
    feedback: { modelFile: string; revision: number; text: string }[];
};
export type ProductSummary = { count: number; references: number; volume: number | null; size?: number[] };
export type Comparison = {
    products: { base: ProductSummary; target: ProductSummary };
    inspections: { base?: Inspection; target?: Inspection };
    [detail: string]: unknown;
};
export type ProjectRecord = { id: string; modelFile: string; revision: number; createdAt: string; files: { path: string; sha256: string }[] };
export type BatchStatus = "passed" | "failed" | "errors" | "review" | "unchecked";
export type BatchSummary = Record<BatchStatus | "total", number>;
export type BatchReport = ProjectRecord & { name: string; summary: BatchSummary };
export type PairResult = Omit<MotionSample, "value"> & { tolerance: number; distanceUnit: "mm"; volumeUnit: "mm3" };
export type BatchItem = Pick<Case, "id" | "parameters"> & { index: number; status: BatchStatus; metrics?: Metrics;
    values?: Record<string, number>; parts?: { id: string; name: string; center: number[]; size: number[]; volume: number }[];
    queries?: object[][]; fit?: PairResult[]; results?: { command: string; value: unknown }[]; measurements?: object[];
    inspection?: Inspection; drawings?: HoleSheet[]; validation?: { passed: boolean; results: object[] };
    featureChanges?: object; error?: { code: string; message: string | { zh: string; en: string }; details?: object } };
export type BoreRow = { face: number; center: number[]; x: number; y: number; diameter: number; depth: number; through: boolean; source?: { refs: string[]; key: string; driven: boolean } };
export type HoleSheet = { id: string; title: string; part?: string; origin: number[]; size: number[]; ready: boolean; error?: string;
    rows: (BoreRow & { number: number })[]; missing: BoreRow[]; unresolved: (BoreRow & { number: number })[]; unsupported: BoreRow[]; overflow: number };
export type StepReadback = { size: number[]; solids: number; volume: number };
export type Handoff = ProjectRecord & { approval: string; actor: string; scope: "product" | "all"; reports: BatchReport[];
    drawings: { id: string; title: string; part?: string; name: string; sha256: string }[]; readback: StepReadback };
export type HandoffReview = Pick<Handoff, "modelFile" | "revision" | "reports" | "drawings" | "scope"> & {
    ready: boolean; included: object[]; excluded: object[]; criteria: string[]; issues: { code: string; id?: string; status?: string }[];
    inspection?: Inspection; readback?: StepReadback; sha256?: string; record?: Handoff };
export type Case = { id?: string; parameters?: Record<string, number>; operations?: Operation[] };
export type PanelValues = Record<string, string | number | boolean>;
export type PanelDefinition = { title: { zh: string; en: string }; fields: object[]; checks?: Check[]; [recipe: string]: unknown };
export type Panel = { id: string; revision: number; fields: { key: string; value: string | number | boolean; [field: string]: unknown }[] };
export type PanelResult = { modelFile: string; head: number; parameterPanel: Panel | null };
export type Metrics = { sizeX: number; sizeY: number; sizeZ: number; volume: number | null; solidCount: number; faceCount: number; valid: boolean; closed?: boolean; area?: number; triangleCount?: number };
export type DesignObject = {
    definition?: string; path?: string[];
    id: string; name: string; partId?: string; ref: string; source?: string; sourceRef?: string; type: string;
    properties: { material?: string; code?: string; name?: string; reference?: boolean; [key: string]: unknown };
    featureIds: string[]; parameterIds: string[];
};
export type PartMetrics = { size: number[]; center: number[]; volume: number; faceCount: number };
export type ChangeReview = {
    assembly?: Pick<AssemblyStructure, "bom" | "dof" | "mobility" | "mates"> & {
        changes: { path: string[]; change: "added" | "modified" | "removed" | "replaced"; from?: string; to?: string }[] };
    external?: ExternalReview[];
    topology?: { uid: string; change: TopologyChange["change"]; featureId: string; name: string; path: string; kind: string; scope: string; from: number; to: number; area?: number; length?: number }[];
    edits?: FeatureEdit[];
    blocked?: BlockedFeature[];
    baseRevision: number; size?: number[]; previousSize?: number[]; volume?: number | null; volumeDelta?: number; rebuilt?: number; reused?: number;
    adjustments?: { key: string; label: { zh: string; en: string }; from: number | string | boolean; to: number | string | boolean; unit?: string }[];
    parameters: { id: string; label?: string | { zh: string; en: string }; unit?: string; from: number; to: number }[];
    parts: { id: string; name: string; change: "added" | "modified" | "removed"; before: PartMetrics | null; after: PartMetrics | null }[];
    patterns: { featureId: string; name: string; diameter: number; otherDiameter?: number; pitch: number; clearance: number }[];
};
export type Trial = { modelFile: string; head: number; runId: string; committed: false; metrics: Metrics; review: ChangeReview; inspection?: Inspection; drawings?: HoleSheet[]; validation: { passed: boolean | null; results: object[] } };
export type BuildOptions = { parameters?: Record<string, unknown>; inputs?: string[]; part?: string; checks?: Check[] };
export interface Workspace {
    readonly modelFile: string;
    readonly revision: number;
    project(): Promise<{ reports: BatchReport[]; handoffs: Handoff[]; id: string; modelFile: string; head: number; selectedModelFile: string; workspace: object | null; models: { modelFile: string; head: number; workspace: object | null }[]; revisions: object[]; parameterPanel: Panel | null; parameterPanelRecipes: string[]; design: { metrics: Metrics; review: ChangeReview; inspection?: Inspection; drawings?: HoleSheet[]; [field: string]: unknown } | null }>;
    open(modelFile: string): Promise<Workspace>;
    document(runId?: string): Promise<{ objects: DesignObject[]; featureModel: object | null; revision: number; inspection?: Inspection; drawings?: HoleSheet[]; product?: ProductSummary; assembly?: AssemblyStructure }>;
    solveSketch(drawing: SketchDrawing, drag?: { point: string; x: number; y: number }): Promise<SketchSolution & { modelFile: string; revision: number }>;
    graph(root?: string, runId?: string): Promise<{ nodes: object[]; edges: object[]; upstream?: string[]; downstream?: string[]; dependentParts?: string[] }>;
    relationships(runId?: string): Promise<{ relationships: object[]; dof?: number; mobility?: AssemblyStructure["mobility"] }>;
    featureOperations(op?: string): { operations: string[] } | { op: string; schema: object };
    editOperations(op?: string, group?: string): object;
    measurementTypes(kind?: string): object;
    commands(filter?: { command?: string; group?: string; search?: string }): Promise<object[]>;
    context(featureId?: string, command?: string): Promise<{
        head: number; modelFile: string; inspection?: Inspection; drawings?: HoleSheet[]; undoneRevisions: number[];
        committed?: { revision: number; parent: number | null; actor: string | null; summary: string; changes?: ChangeReview };
        [field: string]: unknown;
    }>;
    setContext(patch: object): Promise<object>;
    readPanel(): Promise<PanelResult & { parameterPanelRecipes: string[]; parameterPanel: (Panel & PanelDefinition & { values: PanelValues; recipe: string; baseRevision: number }) | null }>;
    publishPanel(panel: PanelDefinition): Promise<PanelResult>;
    previewPanel(panelId: string, values: PanelValues, summary?: string, repairs?: Operation[]): Promise<Trial>;
    applyPanel(panelId: string, values: PanelValues, summary?: string, repairs?: Operation[]): Promise<Workspace>;
    geometry(kind: string, selector?: object, runId?: string): Promise<{ items: object[] }>;
    trace(reference: string, runId?: string): Promise<GeometryTrace>;
    fit(pairs: { from: string; to: string }[], tolerance?: number, runId?: string): Promise<{ items: object[] }>;
    inspect(runId?: string, pairs?: { from: string; to: string }[], tolerance?: number): Promise<{ revision: number; inspection: Inspection | null; fit?: PairResult[] }>;
    motion(range: MotionRange, runId?: string): Promise<MotionResult>;
    query(requests: Request[], runId?: string): Promise<{ results: object[] }>;
    measure(measurements: Measurement[], runId?: string): Promise<{ items: object[] }>;
    check(checks: Check[], runId?: string): Promise<{ passed: boolean; results: object[] }>;
    evaluate(cases: Case[], options?: { requests?: Request[]; measurements?: Measurement[]; checks?: Check[];
        queries?: { kind: "faces" | "edges" | "solids" | "holes" | "vertices"; selector?: string | object }[];
        pairs?: { from: string; to: string }[]; tolerance?: number; report?: string
    }): Promise<{ modelFile: string; revision: number; items: BatchItem[]; summary: BatchSummary; report?: BatchReport }>;
    handoff(options: { action: "review" | "issue"; approval?: string; scope?: "product" | "all"; checks?: string[];
        reports?: string[]; drawings?: string[]; language?: "zh" | "en" }): Promise<HandoffReview>;
    fork(options?: { name?: string; revision?: number; runId?: string }): Promise<Workspace>;
    build(source: string, summary: string, options?: BuildOptions): Promise<Workspace>;
    importModel(file: string, summary: string, metadataFile?: string, checks?: Check[]): Promise<Workspace>;
    setGeometryIdFormat(formats: { faceFormat?: string; edgeFormat?: string }, summary: string): Promise<Workspace>;
    edit(operations: Operation[], summary: string, checks?: Check[]): Promise<Workspace>;
    editDirect(operations: Operation[], summary: string, checks?: Check[], parameters?: object): Promise<Workspace>;
    editRelationships(operations: Operation[], summary: string, checks?: Check[]): Promise<Workspace>;
    validate(operations: Operation[], checks?: Check[]): Promise<object>;
    diagnose(operations: Operation[], checks?: Check[]): Promise<Diagnosis>;
    trial(operations: Operation[], checks?: Check[]): Promise<Trial>;
    trialBuild(source: string, options?: BuildOptions): Promise<Trial>;
    trialImport(file: string, metadataFile?: string, checks?: Check[]): Promise<Trial>;
    trialDirect(operations: Operation[], checks?: Check[], parameters?: object): Promise<Trial>;
    trialRelationships(operations: Operation[], checks?: Check[]): Promise<Trial>;
    commit(runId: string, summary: string, checks?: Check[]): Promise<Workspace>;
    undo(): Promise<Workspace>;
    redo(): Promise<Workspace>;
    restore(revision: number): Promise<Workspace>;
    exportDrawing(drawingId: string, language?: "zh" | "en"): Promise<{ name: string; path: string; mediaType: string; report: HoleSheet }>;
    exportSource(featureId: string, format: "sc" | "step"): Promise<{
        name: string; path: string; mediaType: string; report: { source: ExternalSource; sha256: string };
    }>;
    export(format: "step" | "stl" | "smp" | "smb" | "zip" | "project", part?: string, scope?: "product" | "all"): Promise<{
        name: string; path: string; mediaType: string;
        report?: { included: {id?: string; name: string}[]; excluded: {id?: string; name: string}[]; unit: "mm"; sources?: ExternalSource[];
            readback?: {size: number[]; volume: number | null; solids?: number; triangles?: number; closed?: boolean} };
    }>;
    compareRevision(targetRevision: number): Promise<Comparison>;
    compareTrial(runId: string): Promise<Comparison>;
    archive(): Promise<void>;
    reopen(): Promise<void>;
}
export declare function createWorkspace(call: (method: string, args: object) => Promise<unknown>, target: { modelFile: string; expectedRevision: number }): Workspace;
export declare function withWorkspace<T>(target: { projectId: string; modelFile?: string; dataDir?: string }, run: (workspace: Workspace) => Promise<T>): Promise<T>;
