import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background, BackgroundVariant, Controls, MarkerType, MiniMap, ReactFlow, ReactFlowProvider,
  useReactFlow, type NodeChange,
} from '@xyflow/react';
import type { ReadingDocument, ReadingHistoryEntry, StructDataset, StructInfo, WorkspaceIndexBuildOptions, WorkspaceIndexBuildState } from '../../shared/types';
import { mergeResolvedStructs } from '../../shared/mergeResolvedStructs';
import { goToHistory, loadDocument, navigateHistory, onDocumentChanged, openRoot, openSource, openSourceLocation, readState, saveState,
  onExport, requestExport, sendExport, failExport, graphReady, resolveIncompleteType, type ResolutionResponse,
  buildWorkspaceIndex, hasWorkspaceIndexActions, listWorkspaceConflicts, onWorkspaceIndexBuild } from './bridge';
import { graphSvg, graphPng } from './exportGraph';
import { copyGraphImage, clipboardError } from './clipboard';
import { StructNode, type StructFlowNode } from './nodes/StructNode';
import { PointerEdge, type PointerFlowEdge } from './edges/PointerEdge';
import type { RecordActions } from './components/RecordContent';
import {
  collapseRelations, createGraphState, expandOneLevel, getVisibleGraph, restoreGraphState, toggleRelation,
  estimateRecordHeight, fieldHandleId, fieldRelationKind, occurrenceDomId, summaryHandleId,
  type GraphState, type NodeView, type RecordProjection, type VisibleGraph,
} from './graph/model';
import { autoLayout, CARD_WIDTH, computeEdgeLanes, placeNewNodes, reflowResizedNodes, type LayoutEdge } from './graph/layout';
import { restoreReadingState, saveReadingEntry, type ReadingUiState } from './graph/readingState';
import { useThemePalette } from './theme';

const nodeTypes = { struct: StructNode };
const edgeTypes = { pointer: PointerEdge };

function estimateHandleFractions(record: RecordProjection): Map<string, number> {
  const handles = new Map<string, number>([[summaryHandleId(record.id), 40]]);
  let y = 96;
  const walk = (item: RecordProjection, depth: number) => {
    if (depth > 0) {
      handles.set(summaryHandleId(item.id), y + 18);
      y += 66;
    }
    if (item.view === 'collapsed') { y += 34; return; }
    y += 29;
    if (item.view === 'layout') y += 74;
    const rowH = item.view === 'layout' ? 34 : 42;
    for (const row of item.rows) {
      if (row.field && fieldRelationKind(row.field) === 'pointer') {
        handles.set(fieldHandleId(item.id, row.field.id), y + rowH / 2);
      }
      y += rowH;
      if (row.child) walk(row.child, depth + 1);
    }
    y += item.view === 'layout' ? 58 : 28;
  };
  walk(record, 0);
  const total = Math.max(y, 120);
  return new Map([...handles.entries()].map(([handleId, handleY]) => [handleId, Math.max(0.08, Math.min(0.92, handleY / total))]));
}

function layoutEdges(graph: VisibleGraph): LayoutEdge[] {
  const fractionsByNode = new Map(graph.nodes.map((record) => [record.id, estimateHandleFractions(record)]));
  return graph.relations.map((relation) => ({
    source: relation.source,
    target: relation.target,
    sourceYFraction: fractionsByNode.get(relation.source)?.get(relation.sourceHandle),
  }));
}

function initialize(dataset: StructDataset, saved: unknown): GraphState {
  const state = restoreGraphState(dataset, saved);
  const graph = getVisibleGraph(dataset, state);
  const edges = layoutEdges(graph);
  if (!Object.keys(state.positions).length) {
    state.positions = autoLayout(graph.nodes.map((record) => ({ id: record.id, width: CARD_WIDTH, height: estimateRecordHeight(record) })), edges);
  } else {
    const sizes = Object.fromEntries(graph.nodes.map((record) => [record.id, { width: CARD_WIDTH, height: estimateRecordHeight(record) }]));
    state.positions = placeNewNodes(graph.structs.map((struct) => struct.id), state.positions, edges, sizes);
  }
  return state;
}

export function App() {
  const [document, setDocument] = useState<ReadingDocument>();
  const documentRef = useRef<ReadingDocument | undefined>(undefined);
  const savedRef = useRef<ReadingUiState | undefined>(undefined);
  const [error, setError] = useState('');
  const [indexBuild, setIndexBuild] = useState<WorkspaceIndexBuildState>({ running: false });
  const [empty, setEmpty] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const acceptDocument = useCallback((next: ReadingDocument) => {
    const previous = documentRef.current;
    if (previous?.history.sessionId === next.history.sessionId && previous.history.revision > next.history.revision) return;
    savedRef.current = restoreReadingState(next, savedRef.current ?? readState());
    documentRef.current = next;
    saveState(savedRef.current);
    setDocument(next);
    setEmpty(false);
  }, []);

  const saveGraph = useCallback((entryId: string, graph: GraphState) => {
    const current = documentRef.current;
    if (!current) return;
    savedRef.current = saveReadingEntry(current, savedRef.current, entryId, graph);
    saveState(savedRef.current);
  }, []);

  const applyResolution = useCallback((entryId: string, response: ResolutionResponse) => {
    const current = documentRef.current;
    const { struct } = response;
    if (!current || current.history.currentId !== entryId || !struct) return;
    const revision = response.revision ?? current.history.revision;
    if (revision < current.history.revision) {
      const active = current.dataset.structs.find((record) => record.id === struct.id);
      return active?.resolvedOrigin && active.layoutDigest === struct.layoutDigest ? current.dataset : undefined;
    }
    const dataset = mergeResolvedStructs(current.dataset, struct, response.extraStructs);
    acceptDocument({ dataset, history: { ...current.history, revision } });
    return dataset;
  }, [acceptDocument]);

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = onDocumentChanged((next) => { if (!cancelled) acceptDocument(next); });
    const unsubscribeIndex = onWorkspaceIndexBuild(setIndexBuild);
    setError('');
    void loadDocument().then((data) => { if (!cancelled) { if (data) acceptDocument(data); else setEmpty(true); } })
      .catch((reason: unknown) => { if (!cancelled) setError(reason instanceof Error ? reason.message : 'Failed to load'); });
    return () => { cancelled = true; unsubscribe(); unsubscribeIndex(); };
  }, [attempt, acceptDocument]);

  if (!document) return <main className="loading-screen"><span className="brand-mark">{'{ }'}</span><h1>Kernel Struct Graph</h1>
    {error ? <><p role="alert">{error}</p><button onClick={() => setAttempt((value) => value + 1)}>Reload</button></>
      : empty ? <div className="welcome-instructions"><p>In C source, place the cursor on a structure type, variable, or member, or select a member expression.</p><p>Right-click and choose <strong>View Struct Map</strong> to explore fields, relationships, and memory layouts here.</p></div>
      : <p role="status">Loading structure relationships…</p>}
  </main>;

  return <ReactFlowProvider key={document.history.currentId}><StructGraph document={document}
    saved={savedRef.current?.entries[document.history.currentId]} indexBuild={indexBuild} onSave={saveGraph} onResolve={applyResolution} /></ReactFlowProvider>;
}

function StructGraph({ document, saved, indexBuild, onSave, onResolve }: {
  document: ReadingDocument; saved: unknown;
  indexBuild: WorkspaceIndexBuildState;
  onSave: (entryId: string, graph: GraphState) => void;
  onResolve: (entryId: string, response: ResolutionResponse) => StructDataset | undefined;
}) {
  const { dataset, history } = document;
  const theme = useThemePalette();
  const [state, setState] = useState(() => initialize(dataset, saved));
  const stateRef = useRef(state);
  stateRef.current = state;
  const initialViewport = useRef(state.viewport);
  const firstFit = useRef(true);
  const [fitRequest, setFitRequest] = useState(0);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [focusedOccurrence, setFocusedOccurrence] = useState<string>();
  const [copying, setCopying] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<{ message: string; error: boolean }>();
  const [panel, setPanel] = useState<'context' | 'diagnostics' | 'index'>();
  const [indexOptions, setIndexOptions] = useState<WorkspaceIndexBuildOptions>({ all: false, relationships: false });
  const [zen, setZen] = useState(false);
  const [showMinimap, setShowMinimap] = useState(true);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const indexScope = useRef<HTMLSelectElement>(null);
  const zenButton = useRef<HTMLButtonElement>(null);
  const [resolutionMessage, setResolutionMessage] = useState('');
  const [resolving, setResolving] = useState<Set<string>>(() => new Set());
  const pendingResolutions = useRef(new Map<string, Promise<StructDataset | undefined>>());
  const preserveResize = useRef(new Set<string>());
  const [measurements, setMeasurements] = useState<Record<string, { width: number; height: number }>>({});
  const flow = useReactFlow<StructFlowNode>();
  const previousMeasurements = useRef(measurements);
  const visible = useMemo(() => getVisibleGraph(dataset, state), [dataset, state]);
  const availableTypes = useMemo(() => new Set(dataset.structs.map((struct) => struct.id)), [dataset]);
  const typesById = useMemo(() => new Map(dataset.structs.map((struct) => [struct.id, struct])), [dataset]);
  const rootOptions = useMemo(() => dataset.structs.filter((struct) => !struct.incomplete).map((struct) => <option key={struct.id} value={struct.id}>{struct.recordKind ?? 'struct'} {struct.name}</option>), [dataset]);
  useEffect(() => {
    if (panel === 'index' && !indexBuild.running) indexScope.current?.focus();
  }, [panel, indexBuild.running]);
  useEffect(() => {
    if (!panel) return;
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !toolbarRef.current?.contains(event.target)) setPanel(undefined);
    };
    window.addEventListener('pointerdown', dismissOutside);
    return () => window.removeEventListener('pointerdown', dismissOutside);
  }, [panel]);
  useEffect(() => {
    const grown = Object.keys(measurements).filter((id) => {
      const previous = previousMeasurements.current[id], next = measurements[id]!;
      if (previous !== next && preserveResize.current.delete(id)) return false;
      return !!previous && (next.height > previous.height + 0.5 || next.width > previous.width + 0.5);
    });
    previousMeasurements.current = measurements;
    if (!grown.length) return;
    setState((current) => {
      const graph = getVisibleGraph(dataset, current);
      const positions = reflowResizedNodes(graph.structs.map((struct) => struct.id), current.positions, measurements, grown);
      return positions === current.positions ? current : { ...current, positions };
    });
  }, [measurements, dataset]);

  const copyImage = async () => {
    setCopying(true);
    setCopyFeedback(undefined);
    try {
      await copyGraphImage(dataset, stateRef.current, theme.exportColors);
      setCopyFeedback({ message: 'Image copied. Paste it into a conversation or document.', error: false });
    } catch (error) { setCopyFeedback({ message: clipboardError(error), error: true }); }
    finally { setCopying(false); }
  };

  useEffect(() => onExport((request) => {
    if (request.entryId !== history.currentId) { failExport(request.exportId, 'The current graph has changed. Export it again.'); return; }
    void (async () => {
      try {
        const image = graphSvg(dataset, stateRef.current, theme.exportColors);
        sendExport(request.exportId, request.format === 'svg' ? image.svg : await graphPng(image));
      } catch (error) { failExport(request.exportId, String(error)); }
    })();
  }), [dataset, history.currentId, theme.exportColors]);
  useEffect(() => graphReady(history.currentId), [history.currentId]);

  useEffect(() => { onSave(history.currentId, state); }, [state, history.currentId, onSave]);
  const persistNow = useCallback(() => {
    onSave(history.currentId, { ...stateRef.current, viewport: flow.getViewport() });
  }, [onSave, history.currentId, flow.getViewport]);
  useEffect(() => () => persistNow(), [persistNow]);
  const previousFit = useRef({ request: fitRequest, count: visible.structs.length });
  useEffect(() => {
    const previous = previousFit.current;
    previousFit.current = { request: fitRequest, count: visible.structs.length };
    if (!firstFit.current && (previous.request === fitRequest || previous.count === visible.structs.length)) return;
    if (firstFit.current && initialViewport.current) { firstFit.current = false; return; }
    firstFit.current = false;
    const timer = window.setTimeout(() => void flow.fitView({ padding: 0.16, duration: 250, maxZoom: 1 }), 100);
    return () => window.clearTimeout(timer);
  }, [visible.structs.length, fitRequest, flow.fitView]);

  const changeGraph = useCallback((change: (current: GraphState) => GraphState, activeDataset = dataset, preservePositions = false) => {
    setState((current) => {
      const next = change(current);
      if (next === current) return current;
      const graph = getVisibleGraph(activeDataset, next);
      const ids = graph.structs.map((struct) => struct.id);
      const sizes = Object.fromEntries(graph.nodes.map((record) => [record.id, measurements[record.id] ?? { width: CARD_WIDTH, height: estimateRecordHeight(record) }]));
      let positions = placeNewNodes(ids, next.positions, layoutEdges(graph), sizes);
      if (!preservePositions) {
        const previous = getVisibleGraph(activeDataset, current).structs.map((struct) => struct.id);
        if (ids.some((id) => !previous.includes(id))) positions = reflowResizedNodes(ids, positions, sizes, previous);
      }
      return { ...next, positions };
    });
    if (!preservePositions) setFitRequest((request) => request + 1);
    setSelectedEdge(null);
  }, [dataset, measurements]);

  const resolveType = (record: StructInfo, layoutDigest?: string) => {
    const pending = pendingResolutions.current.get(record.id);
    if (pending) return pending;
    setResolutionMessage('');
    setResolving((current) => new Set(current).add(record.id));
    const task = resolveIncompleteType(record.id, record.name, layoutDigest).then((response) => {
      if (response.struct?.id !== record.id || response.struct.incomplete) {
        setResolutionMessage(response.message ?? 'No workspace definition was found.');
        return;
      }
      if (measurements[record.id]) preserveResize.current.add(record.id);
      return onResolve(history.currentId, response);
    }).finally(() => {
      pendingResolutions.current.delete(record.id);
      setResolving((current) => {
        const next = new Set(current);
        next.delete(record.id);
        return next;
      });
    });
    pendingResolutions.current.set(record.id, task);
    return task;
  };

  const canResolve = (target: StructInfo | undefined): boolean =>
    !!target?.incomplete && (!!dataset.indexAvailable || (target.indexCandidateCount ?? 0) > 0);

  const handleToggle = (id: string, fieldId: string) => {
    const owner = visible.occurrences.get(id);
    const field = owner?.struct.fields.find((item) => item.id === fieldId);
    const target = field?.targetStructId ? typesById.get(field.targetStructId) : undefined;
    if (field && fieldRelationKind(field) === 'pointer' && !owner?.expanded.includes(fieldId) && target && canResolve(target)) {
      void resolveType(target).then((updated) => {
        if (!updated) return;
        changeGraph((current) => {
          const activeField = getVisibleGraph(updated, current).occurrences.get(id)?.struct.fields.find((item) => item.id === fieldId);
          if (activeField?.targetStructId !== target.id) return current;
          return expandOneLevel(updated, current, id, [fieldId], 'pointer');
        }, updated, true);
      });
      return;
    }
    changeGraph((current) => toggleRelation(dataset, current, id, fieldId));
  };

  const handleSelectVariant = (structId: string, structName: string, layoutDigest: string) => {
    const record = typesById.get(structId);
    if (record?.name !== structName || record.layoutDigest === layoutDigest) return;
    void resolveType(record, layoutDigest).then((updated) => {
      if (updated) setState((current) => restoreGraphState(updated, current));
    });
  };

  const setView = useCallback((id: string, view: NodeView) => {
    setState((current) => ({ ...current, views: { ...current.views, [id]: view }, pages: { ...current.pages, [id]: 0 } }));
  }, []);

  const actions: RecordActions = {
    view: setView,
    toggle: handleToggle,
    expand: (id, fieldIds, kind) => {
      const owner = visible.occurrences.get(id);
      const toResolve = new Set(kind === 'pointer' ? owner?.struct.fields.filter((field) => fieldIds.includes(field.id)
        && !owner.expanded.includes(field.id) && canResolve(typesById.get(field.targetStructId ?? ''))).map((field) => field.id) : []);
      const immediate = fieldIds.filter((fieldId) => !toResolve.has(fieldId));
      if (immediate.length) changeGraph((current) => expandOneLevel(dataset, current, id, immediate, kind), dataset, !!toResolve.size);
      for (const fieldId of toResolve) handleToggle(id, fieldId);
    },
    collapse: (id) => changeGraph((current) => collapseRelations(dataset, current, id)),
    source: openSource,
    sourceLocation: openSourceLocation,
    selectVariant: handleSelectVariant,
    openIndex: hasWorkspaceIndexActions ? () => { setZen(false); setPanel('index'); } : undefined,
    pointerStatus: (id) => {
      const target = typesById.get(id);
      if (resolving.has(id) && target?.incomplete) return 'resolving';
      if (canResolve(target)) return 'resolvable';
      if (target?.incomplete) return 'index-needed';
    },
    page: (id, page) => setState((current) => ({ ...current, pages: { ...current.pages, [id]: page } })),
    filter: (id, filter) => setState((current) => ({ ...current, filters: { ...current.filters, [id]: filter }, pages: { ...current.pages, [id]: 0 } })),
    kinds: (id, kinds) => setState((current) => ({ ...current, kindFilters: { ...current.kindFilters, [id]: kinds }, pages: { ...current.pages, [id]: 0 } })),
  };

  const nodes: StructFlowNode[] = visible.nodes.map((record) => ({
    id: record.id,
    type: 'struct',
    position: state.positions[record.id] ?? { x: 0, y: 0 },
    measured: measurements[record.id],
    selected: selectedNode === record.id,
    deletable: false,
    dragHandle: '.node-header',
    data: {
      record, root: record.id === state.rootId, actions, availableTypes, focusedId: focusedOccurrence, resolving: resolving.has(record.struct.id),
    },
  }));

  const handleSelectEdge = useCallback((edgeId: string) => {
    setSelectedEdge(edgeId);
    setSelectedNode(null);
  }, []);

  const edgeLanes = useMemo(() => {
    const fractionsByNode = new Map(visible.nodes.map((record) => [record.id, estimateHandleFractions(record)]));
    const heightById = new Map(visible.nodes.map((record) => [record.id, measurements[record.id]?.height ?? estimateRecordHeight(record)]));
    const widthById = new Map(visible.nodes.map((record) => [record.id, measurements[record.id]?.width ?? CARD_WIDTH]));
    return computeEdgeLanes(visible.relations.map((relation) => {
      const fromPos = state.positions[relation.source] ?? { x: 0, y: 0 };
      const toPos = state.positions[relation.target] ?? { x: 0, y: 0 };
      const frac = fractionsByNode.get(relation.source)?.get(relation.sourceHandle) ?? 0.5;
      const fromHeight = heightById.get(relation.source) ?? 480;
      const fromWidth = widthById.get(relation.source) ?? CARD_WIDTH;
      return {
        id: relation.id,
        source: relation.source,
        target: relation.target,
        sourceX: fromPos.x + fromWidth,
        sourceY: fromPos.y + fromHeight * frac,
        targetX: toPos.x,
        targetY: toPos.y + 40,
      };
    }));
  }, [visible, state.positions, measurements]);

  const edges: PointerFlowEdge[] = visible.relations.map((relation) => {
    const color = theme.pointer;
    const highlighted = selectedEdge === relation.id || relation.source === selectedNode || relation.target === selectedNode;
    const dimmed = !!selectedNode && !highlighted;
    const lane = edgeLanes.get(relation.id);
    const label = `${relation.memberPath.length > 12 ? relation.memberPath.slice(0, 9) + '…' : relation.memberPath} · Pointer`;
    return {
      id: relation.id,
      type: 'pointer',
      source: relation.source,
      target: relation.target,
      sourceHandle: relation.sourceHandle,
      targetHandle: 'in',
      ariaLabel: `Pointer type relation from ${relation.memberPath} to ${dataset.structs.find((struct) => struct.id === relation.target)?.name ?? relation.target}`,
      style: { stroke: color, strokeWidth: highlighted ? 2.5 : 1.6, strokeDasharray: '6 5', opacity: dimmed ? 0.3 : 1 },
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
      interactionWidth: 20,
      deletable: false,
      selected: selectedEdge === relation.id,
      data: {
        label,
        color,
        highlighted,
        dimmed,
        centerX: lane?.centerX,
        labelOffsetY: lane?.labelOffsetY,
        onSelect: handleSelectEdge,
      },
    };
  });

  const onNodesChange = useCallback((changes: NodeChange<StructFlowNode>[]) => {
    const dimensions = changes.filter((change) => change.type === 'dimensions' && change.dimensions);
    if (dimensions.length) setMeasurements((current) => {
      let next = current;
      for (const change of dimensions) if (change.type === 'dimensions' && change.dimensions) {
        const previous = current[change.id];
        if (previous?.width === change.dimensions.width && previous?.height === change.dimensions.height) continue;
        if (next === current) next = { ...current };
        next[change.id] = change.dimensions;
      }
      return next;
    });
    const positions = changes.filter((change) => change.type === 'position' && change.position);
    if (positions.length) setState((current) => {
      const next = { ...current.positions };
      for (const change of positions) if (change.type === 'position' && change.position) next[change.id] = change.position;
      return { ...current, positions: next };
    });
    for (const change of changes) if (change.type === 'select' && change.selected) setSelectedNode(change.id);
  }, []);

  const arrange = () => {
    const positions = autoLayout(flow.getNodes().map((node) => ({
      id: node.id, width: node.measured?.width ?? CARD_WIDTH, height: node.measured?.height ?? 480,
    })), layoutEdges(visible));
    setState((current) => ({ ...current, positions: { ...current.positions, ...positions } }));
    window.setTimeout(() => void flow.fitView({ padding: 0.16, duration: 250, maxZoom: 1 }), 50);
  };

  const activeRelation = visible.relations.find((relation) => relation.id === selectedEdge);
  const currentEntry = history.entries[history.index]!;
  const filename = (file?: string) => file?.replaceAll('\\', '/').split('/').at(-1) ?? 'Demo data';
  const entryLabel = (entry: ReadingHistoryEntry) => [
    `${entry.recordKind} ${entry.name}`,
    entry.sourceFile ? `${filename(entry.sourceFile)}${entry.sourceLine ? `:${entry.sourceLine}` : ''}` : undefined,
    entry.architecture,
    entry.mode === 'mock' ? 'Demo data' : entry.mode === 'manual' ? 'Manual arguments' : filename(entry.output ?? entry.translationUnit),
    entry.configFingerprint ? `CONFIG ${entry.configFingerprint}` : undefined,
  ].filter(Boolean).join(' · ');
  const entryTitle = (entry: ReadingHistoryEntry) => `${entryLabel(entry)}\nSource: ${entry.sourceFile ?? 'Demo data'}\nTranslation unit: ${entry.translationUnit ?? 'None'}${entry.output ? `\nBuild output: ${entry.output}` : ''}`;
  const compilation = dataset.compilation;
  const compilationTitle = compilation && `Compilation context · ${compilation.mode === 'database' ? 'compile_commands.json' : 'Manual arguments'}${compilation.configHeaders?.length ? ' · CONFIG' : ''}`;
  const diagnostics = dataset.diagnostics ?? [];

  return (
    <main className="app-shell">
      {!zen && <header className="app-header">
        <div className="brand"><span className="brand-mark" aria-hidden="true">{'{ }'}</span><h1>Kernel Struct Graph</h1></div>
        <nav className="reading-navigation" aria-label="Reading navigation">
          <button aria-label="Back" disabled={history.index <= 0} onClick={() => { persistNow(); navigateHistory('back'); }}>← Back</button>
          <button aria-label="Forward" disabled={history.index >= history.entries.length - 1} onClick={() => { persistNow(); navigateHistory('forward'); }}>Forward →</button>
          <select aria-label="Reading history" value={history.currentId} title={entryTitle(currentEntry)} onChange={(event) => { persistNow(); goToHistory(event.target.value); }}>
            {history.entries.map((entry, index) => <option key={entry.id} value={entry.id} title={entryTitle(entry)}>{index + 1}. {entryLabel(entry)}</option>)}
          </select>
          <span className="history-count" title="Save parsed snapshots and graph state for the 20 most recent entries in this window">{history.index + 1}/{history.entries.length}</span>
        </nav>
        <span className={`demo-badge ${dataset.dataSource === 'clang' ? 'clang-badge' : ''}`} title={dataset.parserVersion}><i />{dataset.dataSource === 'clang' ? 'Parsed with Clang' : 'Demo data'}</span>
      </header>}
      {!zen && <div className="toolbar" ref={toolbarRef} onKeyDown={(event) => {
        if (panel && event.key === 'Escape') {
          setPanel(undefined);
          toolbarRef.current?.querySelector<HTMLButtonElement>(`[aria-controls="graph-${panel}"]`)?.focus();
        }
      }}>
        <div className="dataset-title" title={`${dataset.title} · ${dataset.architecture}`}><strong>{dataset.title}</strong><code>{dataset.architecture}</code></div>
        <div className="toolbar-actions">
          {dataset.dataSource === 'clang' && <select aria-label="Root structure" value={state.rootId} onChange={(event) => {
            persistNow(); openRoot(event.target.value);
          }}>{rootOptions}</select>}
          <select aria-label="Focus an expanded structure" value="" onChange={(event) => {
            const id = event.target.value;
            const occurrence = visible.occurrences.get(id);
            if (occurrence) {
              setSelectedNode(occurrence.nodeId); setFocusedOccurrence(id);
              const element = window.document.getElementById(occurrenceDomId(id));
              if (element) {
                const bounds = element.getBoundingClientRect(), point = flow.screenToFlowPosition({ x: bounds.left, y: bounds.top });
                void flow.fitBounds({ ...point, width: bounds.width / flow.getViewport().zoom, height: bounds.height / flow.getViewport().zoom }, { padding: 0.3, duration: 250 });
              }
            }
          }}><option value="">Focus type…</option>{[...visible.occurrences.values()].map((record) => <option key={record.id} value={record.id}>{record.memberPath ? `${record.memberPath}: ` : ''}{record.struct.name}</option>)}</select>
          <button onClick={arrange} title="Arrange nodes using their actual dimensions">Auto Layout</button>
          <button onClick={() => void flow.fitView({ padding: 0.16, duration: 250, maxZoom: 1 })}>Fit View</button>
          <button onClick={() => requestExport(history.currentId)}>Export Image</button>
          <button onClick={() => void copyImage()} disabled={copying} title="Copy the expanded graph as a PNG to paste into a conversation or document">{copying ? 'Copying…' : 'Copy Image'}</button>
          <button className="reset-button" onClick={() => {
            setState(initialize(dataset, createGraphState(dataset)));
            setSelectedNode(null); setSelectedEdge(null);
            window.setTimeout(() => void flow.fitView({ padding: 0.16, duration: 250, maxZoom: 1 }), 100);
          }}>Reset</button>
        </div>
        <div className="toolbar-toggles">
          {hasWorkspaceIndexActions && <button aria-label="Workspace Index" aria-expanded={panel === 'index'} aria-controls="graph-index"
            title="Build the workspace index or browse conflicts" onClick={() => setPanel(panel === 'index' ? undefined : 'index')}>
            {indexBuild.running ? 'Index…' : 'Index'}
          </button>}
          <button className="context-trigger" aria-expanded={panel === 'context'} aria-controls="graph-context" title={compilationTitle}
            onClick={() => setPanel(panel === 'context' ? undefined : 'context')}>
            <span>Context</span>
            {compilationTitle && <span className="context-trigger-description" aria-hidden="true">{compilationTitle}</span>}
          </button>
          {!!diagnostics.length && <button className="diagnostics-trigger" aria-label={`${diagnostics.length} Clang diagnostics`}
            aria-expanded={panel === 'diagnostics'} aria-controls="graph-diagnostics" onClick={() => setPanel(panel === 'diagnostics' ? undefined : 'diagnostics')}>
            ⚠ {diagnostics.length}
          </button>}
          <button ref={zenButton} title="Expand canvas" onClick={() => { setPanel(undefined); setZen(true); }}>Zen</button>
        </div>
        {panel === 'index' && <section id="graph-index" className="toolbar-popover index-popover" aria-label="Workspace Index">
          <form onSubmit={(event) => {
            event.preventDefault();
            if (!indexBuild.running) buildWorkspaceIndex(history.currentId, indexOptions);
          }}>
            <label>Index scope
              <select ref={indexScope} value={indexOptions.all ? 'all' : 'representative'} disabled={indexBuild.running}
                onChange={(event) => setIndexOptions({ ...indexOptions, all: event.target.value === 'all' })}>
                <option value="representative">Representative translation units</option>
                <option value="all">All C compile commands</option>
              </select>
            </label>
            <label>Analysis depth
              <select value={indexOptions.relationships ? 'relationships' : 'types'} disabled={indexBuild.running}
                onChange={(event) => setIndexOptions({ ...indexOptions, relationships: event.target.value === 'relationships' })}>
                <option value="types">Types and reverse references</option>
                <option value="relationships">Types and kernel relationships</option>
              </select>
            </label>
            <div className="index-popover-actions">
              <button type="submit" disabled={indexBuild.running}>Build Workspace Struct Index</button>
              <button type="button" disabled={indexBuild.running} onClick={() => listWorkspaceConflicts(history.currentId)}>List Conflicting Struct Definitions</button>
            </div>
          </form>
          {indexBuild.message && <p className="index-build-feedback" role={indexBuild.error ? 'alert' : 'status'}>{indexBuild.message}</p>}
        </section>}
        {panel === 'context' && <section id="graph-context" className="toolbar-popover compilation-context" aria-label="Dataset context">
          <p className="demo-notice" title={dataset.sourceFile}>{dataset.description}</p>
          {compilation && <>
            <h2>{compilationTitle}</h2>
            <dl><dt>Translation unit</dt><dd><code>{compilation.translationUnit}</code></dd>
              <dt>Working directory</dt><dd><code>{compilation.directory}</code></dd>
              {compilation.database && <><dt>Database</dt><dd><code>{compilation.database}</code></dd></>}
              {compilation.compiler && <><dt>Recorded compiler</dt><dd><code>{compilation.compiler}</code></dd></>}
              {compilation.output && <><dt>Build output</dt><dd><code>{compilation.output}</code></dd></>}
              {compilation.configHeaders?.map((header) => <div className="config-header" key={header.file}><dt>CONFIG</dt><dd><code>{header.file}</code> · SHA256 <code>{header.sha256.slice(0, 16)}</code></dd></div>)}
            </dl>
            <p>Effective parser arguments</p><pre>{JSON.stringify(dataset.compileArgs, null, 2)}</pre>
            {!!compilation.removedArguments.length && <><p>Removed output, warning-as-error, and compatibility arguments</p><pre>{JSON.stringify(compilation.removedArguments)}</pre></>}
          </>}
        </section>}
        {!!diagnostics.length && panel === 'diagnostics' && <section id="graph-diagnostics" className="toolbar-popover parse-diagnostics" aria-label="Clang diagnostics">
          <h2>{diagnostics.length} Clang diagnostics</h2>
          <ul>{diagnostics.map((diagnostic, index) => <li key={index}><code>{diagnostic.severity}</code> {diagnostic.message}{diagnostic.source && <span> · {diagnostic.source.file}:{diagnostic.source.line}</span>}</li>)}</ul>
        </section>}
      </div>}
      <section className="graph-canvas" aria-label="Structure relationship canvas">
        <ReactFlow<StructFlowNode, PointerFlowEdge> nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onNodesChange={onNodesChange}
          onNodeClick={(_, node) => { setSelectedNode(node.id); setSelectedEdge(null); }}
          onNodeDoubleClick={(event, node) => {
            if (event.target instanceof Element && event.target.closest('button, select, input, .nodrag, .nopan, .embedded-record')) return;
            setView(node.id, state.views[node.id] === 'collapsed' ? 'fields' : 'collapsed');
          }}
          onEdgeClick={(_, edge) => { setSelectedEdge(edge.id); setSelectedNode(null); }}
          onPaneClick={() => { setSelectedNode(null); setSelectedEdge(null); }}
          onMoveEnd={(_, viewport) => setState((current) => ({ ...current, viewport }))}
          nodesConnectable={false} deleteKeyCode={null} minZoom={0.15} maxZoom={1.8}
          defaultViewport={initialViewport.current} fitView={!initialViewport.current} fitViewOptions={{ padding: 0.16, maxZoom: 1 }}
          colorMode={theme.colorMode} panOnScroll proOptions={{ hideAttribution: false }}>
          <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--grid)" />
          <Controls showInteractive={false} />
          {showMinimap && <MiniMap pannable zoomable style={{ width: 150, height: 96 }}
            nodeColor={(node) => node.id === state.rootId ? theme.accent : theme.minimapNode} maskColor="var(--minimap-mask)" />}
        </ReactFlow>
        {zen && <button className="exit-zen" autoFocus onClick={() => {
          setZen(false);
          window.requestAnimationFrame(() => zenButton.current?.focus());
        }}>Exit Zen</button>}
        <button className={`minimap-toggle${showMinimap ? ' is-open' : ''}`} aria-label="MiniMap" aria-pressed={showMinimap}
          title={showMinimap ? 'Hide MiniMap' : 'Show MiniMap'} onClick={() => setShowMinimap(!showMinimap)}>MiniMap</button>
        {(copyFeedback || resolutionMessage) && <div className="canvas-feedback">
          {copyFeedback && <div className={`copy-feedback${copyFeedback.error ? ' is-error' : ''}`} role={copyFeedback.error ? 'alert' : 'status'}>{copyFeedback.message}</div>}
          {resolutionMessage && <div className="resolution-feedback" role="alert">{resolutionMessage}
            <button onClick={() => setResolutionMessage('')} aria-label="Dismiss workspace index message">×</button>
          </div>}
        </div>}
        {activeRelation && <aside className="relation-detail"><span className="detail-eyebrow">Member declaration relationship</span><button aria-label="Close relationship details" onClick={() => setSelectedEdge(null)}>×</button>
          <code>{activeRelation.memberPath}</code><p>{activeRelation.field.type}</p>
          <span>Pointer type declaration: this does not identify the runtime object being referenced.</span>
        </aside>}
      </section>
      {!zen && <footer className="status-bar"><div className="legend"><span><i className="legend-embedded-toggle">▸</i>Embedded members inline</span><span><i className="legend-line pointer" />Pointer reference</span><span><i className="legend-dot function" />Function pointer</span></div>
        <span className="interaction-hint">Drag a header to move · Scroll to pan · Ctrl / ⌘ + scroll to zoom</span>
        <span className="graph-count" role="status">Types: {visible.structs.length} <b>·</b> Embedded: {visible.occurrences.size - visible.structs.length} <b>·</b> Pointer links: {visible.relations.length}</span>
      </footer>}
    </main>
  );
}
