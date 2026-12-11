export type FieldKind =
  | 'scalar'
  | 'pointer'
  | 'function-pointer'
  | 'embedded'
  | 'array'
  | 'bitfield'
  | 'union';

export interface StructField {
  id: string;
  name: string;
  type: string;
  canonicalType?: string;
  kind: FieldKind;
  offsetBits?: number;
  sizeBits?: number;
  targetStructId?: string;
  relationKind?: 'embedded' | 'pointer';
  pointerDepth?: number;
  arrayLength?: number;
  elementSizeBits?: number;
  flexibleArray?: boolean;
  source?: SourceLocation;
}

export interface SourceLocation {
  file: string;
  line: number;
  column: number;
  endLine?: number;
}

export interface ParseDiagnostic {
  severity: 'note' | 'warning' | 'error' | 'fatal';
  message: string;
  source?: SourceLocation;
}

export type StructSelection =
  | { status: 'resolved'; structId: string; spelling: string; type: string; source?: SourceLocation }
  | { status: 'unresolved' | 'not-record' | 'incomplete'; message: string; type?: string };

export interface ResolvedOrigin {
  kind: 'workspace-index';
  sourceTu: string;
  headerFile: string;
  configFingerprint?: string;
  candidateCount: number;
}

export interface StructVariantOccurrence {
  tuPath: string;
  definedAt?: SourceLocation;
  configFingerprint?: string;
  architecture: string;
  contextKey: string;
  activeDefines?: string[];
}

export interface StructLayoutVariant {
  layoutDigest: string;
  variantId: string;
  recordKind: 'struct' | 'union';
  sizeBits?: number;
  alignBits?: number;
  sizeBytes?: number;
  alignBytes?: number;
  fields: StructField[];
  source?: SourceLocation;
  occurrences: StructVariantOccurrence[];
}

export interface IndexedStructGroup {
  name: string;
  anonymousScope?: string;
  hasConflict: boolean;
  variants: StructLayoutVariant[];
}

export interface StructInfo {
  id: string;
  name: string;
  recordKind?: 'struct' | 'union';
  sizeBits?: number;
  alignBits?: number;
  layoutSource: 'mock' | 'clang' | 'dwarf' | 'btf' | 'unknown';
  fields: StructField[];
  source?: SourceLocation;
  aliases?: string[];
  incomplete?: boolean;
  layoutDigest?: string;
  resolvedOrigin?: ResolvedOrigin;
  layoutVariants?: StructLayoutVariant[];
  hasConflict?: boolean;
  indexCandidateCount?: number;
}

export interface StructDataset {
  id: string;
  title: string;
  description: string;
  architecture: string;
  rootId: string;
  structs: StructInfo[];
  initialRelations: { structId: string; fieldId: string }[];
  dataSource?: 'mock' | 'clang';
  sourceFile?: string;
  compileArgs?: string[];
  diagnostics?: ParseDiagnostic[];
  parserVersion?: string;
  compilation?: CompilationContext;
  functions?: { usr: string; name: string; source?: SourceLocation; definition: boolean }[];
  analysis?: KernelAnalysis;
  indexAvailable?: boolean;
}

export interface AnalysisEvidence {
  ownerStructId?: string;
  member?: string;
  source?: SourceLocation;
  confidence?: 'confirmed' | 'candidate';
  [key: string]: unknown;
}
export interface KernelAnalysis {
  scopeFiles: string[];
  ownership: AnalysisEvidence[];
  callbacks: AnalysisEvidence[];
  accesses: AnalysisEvidence[];
  calls: AnalysisEvidence[];
  parameterAccesses: AnalysisEvidence[];
  unresolved: AnalysisEvidence[];
  truncated: boolean;
  evidenceLimit: number;
  limitations: string[];
}

export interface DriverQuery {
  status: 'disabled' | 'not-allowed' | 'queried';
  compiler?: string;
  target?: string;
  arguments?: string[];
  systemIncludes?: string[];
  excludedBuiltinIncludes?: string[];
}

export interface CompilationContext {
  mode: 'database' | 'manual';
  directory: string;
  translationUnit: string;
  database?: string;
  databaseFingerprint?: string;
  compiler?: string;
  driverQuery?: DriverQuery;
  output?: string;
  removedArguments: string[];
  userRemovedArguments?: string[];
  responseFiles?: string[];
  configHeaders?: { file: string; sha256: string }[];
}

export interface ReadingHistoryEntry {
  id: string;
  rootId: string;
  name: string;
  recordKind: 'struct' | 'union';
  sourceFile?: string;
  sourceLine?: number;
  architecture: string;
  mode: 'mock' | 'manual' | 'database';
  translationUnit?: string;
  output?: string;
  configFingerprint?: string;
}

export interface ReadingHistorySnapshot {
  sessionId: string;
  revision: number;
  entries: ReadingHistoryEntry[];
  index: number;
  currentId: string;
}

export interface ReadingDocument {
  dataset: StructDataset;
  history: ReadingHistorySnapshot;
}

export interface WorkspaceIndexBuildOptions {
  all: boolean;
  relationships: boolean;
}

export type ThemeKind = 'dark' | 'light' | 'hc-dark' | 'hc-light';

export interface WorkspaceIndexBuildState {
  running: boolean;
  message?: string;
  error?: boolean;
}

export type WebviewMessage =
  | { type: 'requestExport'; entryId: string }
  | { type: 'saveExport'; exportId: string; data: string }
  | { type: 'exportFailed'; exportId: string; message: string }
  | { type: 'ready'; entryId: string }
  | { type: 'loadDataset'; requestId: string }
  | { type: 'navigateHistory'; direction: 'back' | 'forward' }
  | { type: 'goToHistory'; entryId: string }
  | { type: 'openRoot'; structId: string }
  | { type: 'openSource'; structId: string; fieldId?: string }
  | { type: 'openSourceLocation'; file: string; line: number; column?: number }
  | ({ type: 'buildWorkspaceIndex'; entryId: string } & WorkspaceIndexBuildOptions)
  | { type: 'listWorkspaceConflicts'; entryId: string }
  | { type: 'resolveIncomplete'; requestId: string; structId: string; structName: string; layoutDigest?: string };

export type ExtensionMessage =
  | { type: 'exportRequested'; entryId: string; exportId: string; format: 'png' | 'svg' }
  | { type: 'empty'; requestId: string; theme?: ThemeKind }
  | ({ type: 'dataset'; requestId: string; indexBuildState?: WorkspaceIndexBuildState; theme?: ThemeKind } & ReadingDocument)
  | ({ type: 'historyChanged' } & ReadingDocument)
  | ({ type: 'workspaceIndexBuildState' } & WorkspaceIndexBuildState)
  | { type: 'themeChanged'; theme: ThemeKind }
  | { type: 'incompleteResolved'; requestId: string; structId: string; struct?: StructInfo;
      extraStructs?: StructInfo[]; message?: string; revision?: number }
  | { type: 'error'; requestId: string; message: string };
