import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background, BackgroundVariant, Controls, MarkerType, MiniMap, ReactFlow, ReactFlowProvider,
  useReactFlow, type Edge, type NodeChange,
} from '@xyflow/react';
import type { ReadingDocument, ReadingHistoryEntry, StructDataset } from '../../shared/types';
import { goToHistory, loadDocument, navigateHistory, onDocumentChanged, openRoot, openSource, readState, saveState, onExport, requestExport, sendExport, failExport, graphReady } from './bridge';
import { graphSvg, graphPng } from './exportGraph';
import { copyGraphImage, clipboardError } from './clipboard';
import { StructNode, type StructFlowNode } from './nodes/StructNode';
import {
  collapseRelations, createGraphState, expandOneLevel, getVisibleGraph, restoreGraphState, toggleRelation,
  type GraphState, type NodeView,
} from './graph/model';
import { autoLayout, placeNewNodes } from './graph/layout';
import { nodeContent, PAGE_SIZE } from './graph/nodeContent';
import { restoreReadingState, saveReadingEntry, type ReadingUiState } from './graph/readingState';

const nodeTypes = { struct: StructNode };
const colors = { embedded: '#54c5b4', pointer: '#a59ae8' };

function initialize(dataset: StructDataset, saved: unknown): GraphState {
  const state = restoreGraphState(dataset, saved);
  const graph = getVisibleGraph(dataset, state);
  if (!Object.keys(state.positions).length) {
    state.positions = autoLayout(graph.structs.map((struct) => ({ id: struct.id, width: 340, height: 200 + Math.min(PAGE_SIZE, struct.fields.length) * 56 })), graph.relations);
  } else {
    state.positions = placeNewNodes(graph.structs.map((struct) => struct.id), state.positions, graph.relations);
  }
  return state;
}

export function App() {
  const [document, setDocument] = useState<ReadingDocument>();
  const documentRef = useRef<ReadingDocument | undefined>(undefined);
  const savedRef = useRef<ReadingUiState | undefined>(undefined);
  const [error, setError] = useState('');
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

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = onDocumentChanged((next) => { if (!cancelled) acceptDocument(next); });
    setError('');
    void loadDocument().then((data) => { if (!cancelled) { if (data) acceptDocument(data); else setEmpty(true); } })
      .catch((reason: unknown) => { if (!cancelled) setError(reason instanceof Error ? reason.message : '加载失败'); });
    return () => { cancelled = true; unsubscribe(); };
  }, [attempt, acceptDocument]);

  if (!document) return <main className="loading-screen"><span className="brand-mark">{'{ }'}</span><h1>Kernel Struct Graph</h1>
    {error ? <><p role="alert">{error}</p><button onClick={() => setAttempt((value) => value + 1)}>重新加载</button></>
      : empty ? <div className="welcome-instructions"><p>在 C 源码中将光标放在结构体类型名、变量名或成员名上，也可选中成员表达式。</p><p>右键选择 <strong>View Struct Map</strong>，即可在这里查看字段、关系和内存布局。</p></div>
      : <p role="status">正在加载结构体关系…</p>}
  </main>;

  return <ReactFlowProvider key={document.history.currentId}><StructGraph document={document}
    saved={savedRef.current?.entries[document.history.currentId]} onSave={saveGraph} /></ReactFlowProvider>;
}

function StructGraph({ document, saved, onSave }: { document: ReadingDocument; saved: unknown; onSave: (entryId: string, graph: GraphState) => void }) {
  const { dataset, history } = document;
  const [state, setState] = useState(() => initialize(dataset, saved));
  const stateRef = useRef(state);
  stateRef.current = state;
  const initialViewport = useRef(state.viewport);
  const firstFit = useRef(true);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<{ message: string; error: boolean }>();
  const [measurements, setMeasurements] = useState<Record<string, { width: number; height: number }>>({});
  const flow = useReactFlow<StructFlowNode>();
  const visible = useMemo(() => getVisibleGraph(dataset, state), [dataset, state]);
  const rootOptions = useMemo(() => dataset.structs.filter((struct) => !struct.incomplete).map((struct) => <option key={struct.id} value={struct.id}>{struct.recordKind ?? 'struct'} {struct.name}</option>), [dataset]);
  const contents = new Map(visible.structs.map((struct) => [struct.id, nodeContent(struct, state.views[struct.id] ?? 'fields', state.pages[struct.id], state.filters[struct.id], state.kindFilters[struct.id])]));

  const copyImage = async () => {
    setCopying(true);
    setCopyFeedback(undefined);
    try {
      await copyGraphImage(dataset, stateRef.current);
      setCopyFeedback({ message: '图片已复制，可直接粘贴到聊天或文档中。', error: false });
    } catch (error) { setCopyFeedback({ message: clipboardError(error), error: true }); }
    finally { setCopying(false); }
  };

  useEffect(() => onExport((request) => {
    if (request.entryId !== history.currentId) { failExport(request.exportId, '当前图形已切换，请重新导出。'); return; }
    void (async () => {
      try {
        const image = graphSvg(dataset, stateRef.current);
        sendExport(request.exportId, request.format === 'svg' ? image.svg : await graphPng(image));
      } catch (error) { failExport(request.exportId, String(error)); }
    })();
  }), [dataset, history.currentId]);
  useEffect(() => graphReady(history.currentId), [history.currentId]);

  useEffect(() => { onSave(history.currentId, state); }, [state, history.currentId, onSave]);
  const persistNow = useCallback(() => {
    onSave(history.currentId, { ...stateRef.current, viewport: flow.getViewport() });
  }, [onSave, history.currentId, flow.getViewport]);
  useEffect(() => () => persistNow(), [persistNow]);
  // React Flow changes its object identity when its viewport initializes;
  // only a changed node count should trigger another automatic fit.
  useEffect(() => {
    if (firstFit.current && initialViewport.current) { firstFit.current = false; return; }
    firstFit.current = false;
    const timer = window.setTimeout(() => void flow.fitView({ padding: 0.16, duration: 250, maxZoom: 1 }), 100);
    return () => window.clearTimeout(timer);
  }, [visible.structs.length, flow.fitView]);

  const changeGraph = useCallback((change: (current: GraphState) => GraphState) => {
    setState((current) => {
      const next = change(current);
      const graph = getVisibleGraph(dataset, next);
      return { ...next, positions: placeNewNodes(graph.structs.map((struct) => struct.id), next.positions, graph.relations, measurements) };
    });
    setSelectedEdge(null);
  }, [dataset, measurements]);

  const setView = useCallback((id: string, view: NodeView) => {
    setState((current) => ({ ...current, views: { ...current.views, [id]: view }, pages: { ...current.pages, [id]: 0 } }));
  }, []);

  const nodes: StructFlowNode[] = visible.structs.map((struct) => ({
    id: struct.id,
    type: 'struct',
    position: state.positions[struct.id] ?? { x: 0, y: 0 },
    measured: measurements[struct.id],
    selected: selectedNode === struct.id,
    deletable: false,
    dragHandle: '.node-header',
    data: {
      struct,
      view: state.views[struct.id] ?? 'fields',
      expanded: state.expanded[struct.id] ?? [],
      root: struct.id === state.rootId,
      page: state.pages[struct.id] ?? 0,
      filter: state.filters[struct.id] ?? '',
      kindFilters: state.kindFilters[struct.id] ?? [],
      onView: (view) => setView(struct.id, view),
      onToggle: (fieldId) => changeGraph((current) => toggleRelation(dataset, current, struct.id, fieldId)),
      onExpandAll: () => changeGraph((current) => expandOneLevel(dataset, current, struct.id, contents.get(struct.id)!.matchingFields.map((field) => field.id))),
      onCollapseRelations: () => changeGraph((current) => collapseRelations(dataset, current, struct.id)),
      onSource: (fieldId) => openSource(struct.id, fieldId),
      onPage: (page) => setState((current) => ({ ...current, pages: { ...current.pages, [struct.id]: page } })),
      onFilter: (filter) => setState((current) => ({ ...current, filters: { ...current.filters, [struct.id]: filter }, pages: { ...current.pages, [struct.id]: 0 } })),
      onKindFilters: (kinds) => setState((current) => ({ ...current, kindFilters: { ...current.kindFilters, [struct.id]: kinds }, pages: { ...current.pages, [struct.id]: 0 } })),
    },
  }));

  const edges: Edge[] = visible.relations.map((relation) => {
    const embedded = relation.field.relationKind ? relation.field.relationKind === 'embedded'
      : relation.field.kind === 'embedded' || relation.field.kind === 'union' || relation.field.kind === 'array';
    const color = embedded ? colors.embedded : colors.pointer;
    const highlighted = selectedEdge === relation.id || relation.source === selectedNode || relation.target === selectedNode;
    return {
      id: relation.id, source: relation.source, target: relation.target,
      sourceHandle: contents.get(relation.source)?.visibleFieldIds.has(relation.field.id) ? relation.field.id : 'summary',
      targetHandle: 'in', type: 'smoothstep',
      label: `${relation.field.name} · ${embedded ? '嵌入' : '指针'}`,
      style: { stroke: color, strokeWidth: highlighted ? 2.5 : 1.6, strokeDasharray: embedded ? undefined : '6 5', opacity: selectedNode && !highlighted ? 0.3 : 1 },
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
      labelStyle: { fill: color, fontSize: 11, fontFamily: 'var(--mono)' },
      labelBgStyle: { fill: 'var(--canvas)' }, labelBgPadding: [7, 5], labelBgBorderRadius: 4,
      interactionWidth: 20, deletable: false, selected: selectedEdge === relation.id,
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
      id: node.id, width: node.measured?.width ?? 340, height: node.measured?.height ?? 480,
    })), visible.relations);
    setState((current) => ({ ...current, positions: { ...current.positions, ...positions } }));
    window.setTimeout(() => void flow.fitView({ padding: 0.16, duration: 250, maxZoom: 1 }), 50);
  };

  const activeRelation = visible.relations.find((relation) => relation.id === selectedEdge);
  const currentEntry = history.entries[history.index]!;
  const filename = (file?: string) => file?.replaceAll('\\', '/').split('/').at(-1) ?? '演示数据';
  const entryLabel = (entry: ReadingHistoryEntry) => `${entry.recordKind} ${entry.name} · ${filename(entry.sourceFile)}${entry.sourceLine ? `:${entry.sourceLine}` : ''} · ${entry.architecture} · ${entry.mode === 'mock' ? '模拟数据' : entry.mode === 'manual' ? '手动参数' : filename(entry.output ?? entry.translationUnit)}${entry.configFingerprint ? ` · CONFIG ${entry.configFingerprint}` : ''}`;
  const entryTitle = (entry: ReadingHistoryEntry) => `${entryLabel(entry)}\n来源：${entry.sourceFile ?? '演示数据'}\n翻译单元：${entry.translationUnit ?? '无'}${entry.output ? `\n构建产物：${entry.output}` : ''}`;

  return (
    <main className="app-shell">
      <header className="app-header">
        <div className="brand"><span className="brand-mark" aria-hidden="true">{'{ }'}</span><div><p>KERNEL STRUCT GRAPH</p><h1>结构体关系浏览器</h1></div><span className="version-badge">v0.11 PREVIEW</span></div>
        <span className={`demo-badge ${dataset.dataSource === 'clang' ? 'clang-badge' : ''}`} title={dataset.parserVersion}><i />{dataset.dataSource === 'clang' ? 'Clang 真实解析' : '模拟数据'}</span>
      </header>
      <nav className="reading-navigation" aria-label="阅读导航">
        <button aria-label="后退" disabled={history.index <= 0} onClick={() => { persistNow(); navigateHistory('back'); }}>← 后退</button>
        <button aria-label="前进" disabled={history.index >= history.entries.length - 1} onClick={() => { persistNow(); navigateHistory('forward'); }}>前进 →</button>
        <select aria-label="阅读历史" value={history.currentId} title={entryTitle(currentEntry)} onChange={(event) => { persistNow(); goToHistory(event.target.value); }}>
          {history.entries.map((entry, index) => <option key={entry.id} value={entry.id} title={entryTitle(entry)}>{index + 1}. {entryLabel(entry)}</option>)}
        </select>
        <span className="history-count" title="保存当前窗口最近 20 次阅读的解析快照与图形状态">{history.index + 1}/{history.entries.length}</span>
      </nav>
      <div className="toolbar">
        <div className="dataset-title"><span className="dataset-icon" aria-hidden="true">◇</span><strong>{dataset.title}</strong><span className="toolbar-divider" /><code>{dataset.architecture}</code></div>
        <div className="toolbar-actions">
          {dataset.dataSource === 'clang' && <select aria-label="起始结构体" value={state.rootId} onChange={(event) => {
            persistNow(); openRoot(event.target.value);
          }}>{rootOptions}</select>}
          <select aria-label="定位已展开的结构体" value="" onChange={(event) => {
            const id = event.target.value;
            if (id) { setSelectedNode(id); void flow.fitView({ nodes: [{ id }], padding: 0.4, duration: 250, maxZoom: 1 }); }
          }}><option value="">定位类型…</option>{visible.structs.map((struct) => <option key={struct.id} value={struct.id}>{struct.name}</option>)}</select>
          <button onClick={arrange} title="按实际节点尺寸重新排列">自动布局</button>
          <button onClick={() => void flow.fitView({ padding: 0.16, duration: 250, maxZoom: 1 })}>适应画布</button>
          <button onClick={() => requestExport(history.currentId)}>导出图片</button>
          <button onClick={() => void copyImage()} disabled={copying} title="复制当前展开图为 PNG，可直接粘贴到聊天或文档中">{copying ? '正在复制…' : '复制图片'}</button>
          <button className="reset-button" onClick={() => {
            setState(initialize(dataset, createGraphState(dataset)));
            setSelectedNode(null); setSelectedEdge(null);
            window.setTimeout(() => void flow.fitView({ padding: 0.16, duration: 250, maxZoom: 1 }), 100);
          }}>重置</button>
        </div>
      </div>
      {copyFeedback && <div className={`copy-feedback${copyFeedback.error ? ' is-error' : ''}`} role={copyFeedback.error ? 'alert' : 'status'}>{copyFeedback.message}</div>}
      <div className="demo-notice" title={dataset.sourceFile}><span aria-hidden="true">ⓘ</span>{dataset.description}</div>
      {dataset.compilation && <details className="compilation-context"><summary>编译上下文 · {dataset.compilation.mode === 'database' ? 'compile_commands.json' : '手动参数'}{dataset.compilation.configHeaders?.length ? ' · CONFIG' : ''}</summary>
        <dl><dt>翻译单元</dt><dd><code>{dataset.compilation.translationUnit}</code></dd>
          <dt>工作目录</dt><dd><code>{dataset.compilation.directory}</code></dd>
          {dataset.compilation.database && <><dt>数据库</dt><dd><code>{dataset.compilation.database}</code></dd></>}
          {dataset.compilation.compiler && <><dt>记录编译器</dt><dd><code>{dataset.compilation.compiler}</code></dd></>}
          {dataset.compilation.output && <><dt>构建产物</dt><dd><code>{dataset.compilation.output}</code></dd></>}
          {dataset.compilation.configHeaders?.map((header) => <div className="config-header" key={header.file}><dt>CONFIG</dt><dd><code>{header.file}</code> · SHA256 <code>{header.sha256.slice(0, 16)}</code></dd></div>)}
        </dl>
        <p>生效的解析参数</p><pre>{JSON.stringify(dataset.compileArgs, null, 2)}</pre>
        {!!dataset.compilation.removedArguments.length && <><p>已移除生成输出、警告升级及兼容处理的参数</p><pre>{JSON.stringify(dataset.compilation.removedArguments)}</pre></>}
      </details>}
      {!!dataset.diagnostics?.length && <details className="parse-diagnostics"><summary>{dataset.diagnostics.length} 条 Clang 诊断</summary>
        <ul>{dataset.diagnostics.map((diagnostic, index) => <li key={index}><code>{diagnostic.severity}</code> {diagnostic.message}{diagnostic.source && <span> · {diagnostic.source.file}:{diagnostic.source.line}</span>}</li>)}</ul>
      </details>}
      <section className="graph-canvas" aria-label="结构体关系画布">
        <ReactFlow<StructFlowNode> nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange}
          onNodeClick={(_, node) => { setSelectedNode(node.id); setSelectedEdge(null); }}
          onNodeDoubleClick={(event, node) => {
            if ((event.target as HTMLElement).closest('button, select')) return;
            setView(node.id, state.views[node.id] === 'collapsed' ? 'fields' : 'collapsed');
          }}
          onEdgeClick={(_, edge) => { setSelectedEdge(edge.id); setSelectedNode(null); }}
          onPaneClick={() => { setSelectedNode(null); setSelectedEdge(null); }}
          onMoveEnd={(_, viewport) => setState((current) => ({ ...current, viewport }))}
          nodesConnectable={false} deleteKeyCode={null} minZoom={0.15} maxZoom={1.8}
          defaultViewport={initialViewport.current} fitView={!initialViewport.current} fitViewOptions={{ padding: 0.16, maxZoom: 1 }}
          colorMode="dark" panOnScroll proOptions={{ hideAttribution: false }}>
          <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--grid)" />
          <Controls showInteractive={false} />
          <MiniMap pannable zoomable nodeColor={(node) => node.id === state.rootId ? '#54c5b4' : '#7772a3'} maskColor="var(--minimap-mask)" />
        </ReactFlow>
        {activeRelation && <aside className="relation-detail"><span className="detail-eyebrow">成员声明关系</span><button aria-label="关闭关系详情" onClick={() => setSelectedEdge(null)}>×</button>
          <code>{activeRelation.field.name}</code><p>{activeRelation.field.type}</p>
          <span>{(activeRelation.field.relationKind === 'embedded' || (!activeRelation.field.relationKind && ['embedded', 'union', 'array'].includes(activeRelation.field.kind))) ? '按值嵌入，成员存储包含目标类型。' : '指针类型声明，不表示运行时实际指向的对象。'}</span>
        </aside>}
      </section>
      <footer className="status-bar"><div className="legend"><span><i className="legend-line embedded" />按值嵌入</span><span><i className="legend-line pointer" />指针引用</span><span><i className="legend-dot function" />函数指针</span></div>
        <span className="interaction-hint">拖动标题移动节点 · 滚动平移 · Ctrl / ⌘ + 滚轮缩放</span>
        <span className="graph-count" role="status">{visible.structs.length} 个类型 <b>·</b> {visible.relations.length} 条关系</span>
      </footer>
    </main>
  );
}
