import { memo, useLayoutEffect } from 'react';
import { Handle, Position, useUpdateNodeInternals, type Node, type NodeProps } from '@xyflow/react';
import type { FieldKind, StructInfo } from '../../../shared/types';
import { computeMemoryLayout, formatBits } from '../../../shared/layout';
import type { NodeView } from '../graph/model';
import { FieldRow } from '../components/FieldRow';
import { MemoryLayout } from '../components/MemoryLayout';
import { nodeContent, PAGE_SIZE } from '../graph/nodeContent';
import { fieldKindLabels, fieldKinds } from '../graph/fieldKinds';

export type StructFlowNode = Node<{
  struct: StructInfo;
  view: NodeView;
  expanded: string[];
  root: boolean;
  page: number;
  filter: string;
  kindFilters: FieldKind[];
  onView: (view: NodeView) => void;
  onToggle: (fieldId: string) => void;
  onExpandAll: () => void;
  onCollapseRelations: () => void;
  onSource: (fieldId?: string) => void;
  onPage: (page: number) => void;
  onFilter: (filter: string) => void;
  onKindFilters: (kinds: FieldKind[]) => void;
}, 'struct'>;

export const StructNode = memo(function StructNode({ id, data, selected }: NodeProps<StructFlowNode>) {
  const updateInternals = useUpdateNodeInternals();
  const { struct, view, expanded } = data;
  const layout = computeMemoryLayout(struct);
  const collapsed = view === 'collapsed';
  const hasLayout = view === 'layout' && layout.complete;
  const content = nodeContent(struct, view, data.page, data.filter, data.kindFilters);
  const relatedFields = content.matchingFields.filter((field) => field.targetStructId);
  const kindFilterKey = data.kindFilters.join(',');
  const filtering = data.kindFilters.length > 0 || (view === 'fields' && !!data.filter.trim());
  const hiddenRelations = expanded.filter((fieldId) => !content.visibleFieldIds.has(fieldId)).length;

  useLayoutEffect(() => {
    updateInternals(id);
  }, [id, view, struct, data.page, data.filter, kindFilterKey, updateInternals]);

  return (
    <article className={`struct-node ${selected ? 'selected' : ''} ${data.root ? 'is-root' : ''}`} aria-label={`${struct.recordKind ?? 'struct'} ${struct.name}`}>
      <Handle type="target" position={Position.Left} id="in" className="node-target" isConnectable={false} />
      {/* Keep all relationship IDs registered while React Flow refreshes bounds
          on the next animation frame after restoring filtered field rows. */}
      {struct.fields.filter((field) => field.targetStructId && !content.visibleFieldIds.has(field.id)).map((field) =>
        <Handle key={field.id} type="source" position={Position.Right} id={field.id} className="hidden-field-handle" isConnectable={false} />)}
      {!collapsed && <Handle type="source" position={Position.Right} id="summary" className={`node-summary ${hiddenRelations ? 'has-relations' : ''}`} isConnectable={false} />}
      <header className="node-header">
        <div className="node-heading"><span className="struct-icon" aria-hidden="true">{'{ }'}</span><div>
          <span className="node-eyebrow">{data.root ? 'ROOT TYPE' : 'RELATED TYPE'}</span>
          <h2><span>{struct.recordKind ?? 'struct'} </span>{struct.name}</h2>
        </div></div>
        <div className="node-header-actions">
        {struct.source && <button className="source-button nodrag nopan" aria-label={`跳转 ${struct.name} 定义`} title={`${struct.source.file}:${struct.source.line}`} onClick={() => data.onSource()}>↗</button>}
        <button className="collapse-button nodrag nopan" onClick={() => data.onView(collapsed ? 'fields' : 'collapsed')}
          aria-label={`${collapsed ? '展开' : '折叠'} ${struct.name} 字段`} title="折叠或展开字段">{collapsed ? '⌄' : '⌃'}</button>
        </div>
      </header>
      <div className="node-meta"><span>{formatBits(struct.sizeBits)}</span><span>align {formatBits(struct.alignBits)}</span><span className="source-badge">{struct.layoutSource === 'mock' ? '模拟' : struct.layoutSource === 'clang' ? 'Clang' : struct.layoutSource}</span></div>
      {collapsed ? <div className="collapsed-summary">{struct.fields.length} 个字段 · {expanded.length} 条已展开关系<Handle type="source" position={Position.Right} id="summary" isConnectable={false} /></div> : <>
        <div className="node-tabs nodrag nopan" role="tablist" aria-label={`${struct.name} 视图`}>
          <button role="tab" aria-selected={view === 'fields'} onClick={() => data.onView('fields')}>Fields <span>{struct.fields.length}</span></button>
          <button role="tab" aria-selected={view === 'layout'} onClick={() => data.onView('layout')}>Memory Layout</button>
        </div>
        <div className="node-kind-filter nodrag nopan" role="group" aria-label={`${struct.name} 字段类型筛选`}>
          <div className="kind-filter-heading"><span>只显示</span><span>可多选</span></div>
          <div className="kind-filter-options">
            <button aria-pressed={!data.kindFilters.length} onClick={() => data.onKindFilters([])}>全部</button>
            {fieldKinds.map((kind) => <button key={kind} aria-pressed={data.kindFilters.includes(kind)}
              title={kind === 'embedded' ? '按值嵌入的结构体成员' : `显示${fieldKindLabels[kind]}成员`}
              onClick={() => data.onKindFilters(data.kindFilters.includes(kind) ? data.kindFilters.filter((value) => value !== kind) : [...data.kindFilters, kind])}>
              {fieldKindLabels[kind]} <span aria-hidden="true">{struct.fields.filter((field) => field.kind === kind).length}</span>
            </button>)}
          </div>
          {filtering && <div className="filter-count">显示 {content.matchingFields.length} / {struct.fields.length} 个字段</div>}
        </div>
        {view === 'fields' && (struct.fields.length > PAGE_SIZE || data.filter) && <div className="node-search nodrag nopan">
          <input aria-label={`筛选 ${struct.name} 字段`} placeholder="筛选字段名称或类型…" value={data.filter} maxLength={200} onChange={(event) => data.onFilter(event.target.value)} />
          {data.filter && <button aria-label={`清除 ${struct.name} 字段筛选`} onClick={() => data.onFilter('')}>×</button>}
        </div>}
        {hasLayout ? <MemoryLayout struct={struct} expanded={expanded} onToggle={data.onToggle} segments={content.segments} /> : <>
          {view === 'layout' && <div className="layout-unknown">布局未知，保留字段关系供继续探索。</div>}
          {struct.incomplete && <div className="layout-unknown">仅有前置声明，缺少完整定义；大小与布局未知。</div>}
          <div className="field-list">{content.fields.map((field) => <FieldRow key={field.id} field={field} expanded={expanded.includes(field.id)} onToggle={() => data.onToggle(field.id)} onSource={() => data.onSource(field.id)} />)}</div>
        </>}
        {!content.totalRows && filtering && <div className="layout-unknown">没有匹配的字段。可选择其他类型或点击“全部”。</div>}
        {hasLayout && !!data.kindFilters.length && <p className="layout-note">表格已按字段类型筛选；内存条和 Padding 总量显示完整布局。</p>}
        {content.totalPages > 1 && <nav className="node-pager nodrag nopan" aria-label={`${struct.name} 字段分页`}>
          <button aria-label={`${struct.name} 上一页`} disabled={content.page === 0} onClick={() => data.onPage(content.page - 1)}>‹</button>
          <span>{content.page + 1} / {content.totalPages} · {content.totalRows} 项</span>
          <button aria-label={`${struct.name} 下一页`} disabled={content.page === content.totalPages - 1} onClick={() => data.onPage(content.page + 1)}>›</button>
        </nav>}
        {!!hiddenRelations && <div className="hidden-relations">{hiddenRelations} 条关系来自其他页或被筛选字段，连接至标题。</div>}
        <footer className="node-footer nodrag nopan">
          <button onClick={data.onExpandAll} disabled={!relatedFields.length || relatedFields.every((field) => expanded.includes(field.id))}>展开一层 <span>↗</span></button>
          <button onClick={data.onCollapseRelations} disabled={!expanded.length}>收起关系</button>
        </footer>
        {view === 'layout' && <div className="padding-total">Padding <code>{formatBits(layout.paddingBits)}</code><span>偏移单位：B / bit</span></div>}
      </>}
    </article>
  );
});
