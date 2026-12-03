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

export type WebviewMessage =
  | { type: 'requestExport'; entryId: string }
  | { type: 'saveExport'; exportId: string; data: string }
  | { type: 'exportFailed'; exportId: string; message: string }
  | { type: 'ready'; entryId: string }
  | { type: 'loadDataset'; requestId: string }
  | { type: 'navigateHistory'; direction: 'back' | 'forward' }
  | { type: 'goToHistory'; entryId: string }
  | { type: 'openRoot'; structId: string }
  | { type: 'openSource'; structId: string; fieldId?: string };

export type ExtensionMessage =
  | { type: 'exportRequested'; entryId: string; exportId: string; format: 'png' | 'svg' }
  | { type: 'empty'; requestId: string }
  | ({ type: 'dataset'; requestId: string } & ReadingDocument)
  | ({ type: 'historyChanged' } & ReadingDocument)
  | { type: 'error'; requestId: string; message: string };
