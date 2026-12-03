import { formatBits } from '../../shared/layout';
import type { StructDataset } from '../../shared/types';
import { fieldHandleId, fieldRelationKind, getVisibleGraph, summaryHandleId, type GraphState, type RecordProjection } from './graph/model';
import { fieldKindLabels } from './graph/fieldKinds';

const escapeXml = (value: unknown) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!);
const shorten = (value: string, max = 43) => value.length > max ? value.slice(0, max - 1) + '…' : value;
const text = (x: number, y: number, value: unknown, color = '#dce5ef', size = 12, anchor: 'start' | 'end' = 'start') => `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" text-anchor="${anchor}">${escapeXml(value)}</text>`;
function wrapWords(value: string, columns: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of value.split(/\s+/).flatMap((word) => word.match(new RegExp(`.{1,${columns}}`, 'g')) ?? [])) {
    if (line && line.length + word.length + 1 > columns) { lines.push(line); line = ''; }
    line += (line ? ' ' : '') + word;
  }
  if (line) lines.push(line);
  return lines;
}
interface ExportRow { name: string; detail: string; kind: string; depth: number; padding?: boolean; embedded?: boolean; handle?: string; summary?: string }

function recordRows(record: RecordProjection, depth = 0): ExportRow[] {
  const rows: ExportRow[] = [];
  if (depth) rows.push({ name: `${record.memberPath}: ${record.struct.name}`, kind: record.template ? 'element template' : 'embedded', depth, embedded: true,
    detail: `${formatBits(record.struct.sizeBits)} · outer offset ${formatBits(record.baseOffsetBits)}${record.template ? ` · ${record.template.flexibleArray ? 'flexible count unknown' : `${record.template.arrayLength ?? '?'} elements`}` : ''} · ${record.view === 'collapsed' ? 'Collapsed' : `${record.content.page + 1}/${record.content.totalPages}`}`,
    summary: summaryHandleId(record.id) });
  for (const row of record.rows) {
    const field = row.field, offset = row.segment?.offsetBits;
    const rootOffset = offset !== undefined && record.baseOffsetBits !== undefined ? record.baseOffsetBits + offset : undefined;
    rows.push({ name: field?.name ?? 'Padding', depth, padding: !field,
      kind: field ? fieldKindLabels[field.kind] : 'padding',
      detail: row.segment ? `${depth ? 'Local ' : 'Offset '}${formatBits(offset)}${depth ? ` · Root ${formatBits(rootOffset)}` : ''} · Size ${formatBits(row.segment.sizeBits)}` : field!.type,
      handle: field && fieldRelationKind(field) === 'pointer' ? fieldHandleId(record.id, field.id) : undefined });
    if (row.child) rows.push(...recordRows(row.child, depth + 1));
  }
  return rows;
}

/** Export the same visible member tree as the canvas, including offscreen cards. */
export function graphSvg(dataset: StructDataset, state: GraphState): { svg: string; width: number; height: number } {
  const graph = getVisibleGraph(dataset, state);
  if (!graph.nodes.length) throw new Error('There are no structures to export.');
  const nodes = graph.nodes.map((record, index) => {
    const rows = recordRows(record), position = state.positions[record.id] ?? { x: index * 490, y: 0 };
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) throw new Error('Invalid node position. Run Auto Layout first.');
    const handles = new Map([[summaryHandleId(record.id), 66]]);
    rows.forEach((row, index) => {
      if (row.handle) handles.set(row.handle, 116 + index * 48);
      if (row.summary) handles.set(row.summary, 116 + index * 48);
    });
    return { record, rows, handles, ...position, height: 126 + rows.length * 48 };
  });
  const byId = new Map(nodes.map((node) => [node.record.id, node]));
  const controlX = graph.relations.flatMap((relation) => {
    const x1 = byId.get(relation.source)!.x + 340, x2 = byId.get(relation.target)!.x;
    const bend = Math.max(50, Math.abs(x2 - x1) / 2);
    return [x1 + bend, x2 - bend];
  });
  const minX = Math.min(...nodes.map((node) => node.x), ...controlX) - 60;
  let minY = Math.min(...nodes.map((node) => node.y)) - 100;
  const width = Math.ceil(Math.max(...nodes.map((node) => node.x + 340), ...controlX) - minX + 60);
  let height = Math.ceil(Math.max(...nodes.map((node) => node.y + node.height)) - minY + 70);
  if (width > 1_000_000 || height > 1_000_000) throw new Error('The graph is too spread out. Run Auto Layout before exporting.');
  const edges = graph.relations.map((relation) => {
    const from = byId.get(relation.source)!, to = byId.get(relation.target)!;
    const x1 = from.x + 340, y1 = from.y + (from.handles.get(relation.sourceHandle) ?? 66), x2 = to.x, y2 = to.y + 32;
    const bend = Math.max(50, Math.abs(x2 - x1) / 2), color = '#a59ae8';
    const labelLength = x2 > x1 ? Math.max(4, Math.min(24, Math.floor((x2 - x1 - 16) / 7))) : 24;
    return `<g><title>${escapeXml(`${from.record.struct.name}.${relation.memberPath} → ${to.record.struct.name}`)}</title><path d="M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}" stroke="${color}" stroke-width="2" fill="none" stroke-dasharray="6 5" marker-end="url(#pointer)"/>${text(x1 + 8, y1 - 8, shorten(relation.memberPath, labelLength), color, 11)}</g>`;
  }).join('');
  const cards = nodes.map((node) => {
    const { record, rows } = node, { struct, content, view } = record;
    const context = view === 'collapsed' ? 'Collapsed' : `${view === 'layout' ? 'Layout' : 'Fields'} · ${content.page + 1}/${content.totalPages} · ${content.totalRows} members`;
    return `<g transform="translate(${node.x},${node.y})"><title>${escapeXml(`${struct.recordKind ?? 'struct'} ${struct.name}`)}</title>
      <rect width="340" height="${node.height}" rx="9" fill="#17212d" stroke="${record.id === state.rootId ? '#54c5b4' : '#465367'}" stroke-width="1.5"/>
      ${text(14, 25, `${struct.recordKind ?? 'struct'} ${shorten(struct.name, 33)}`, '#70d3c2', 15)}
      ${text(14, 46, `${formatBits(struct.sizeBits)} · align ${formatBits(struct.alignBits)} · ${struct.fields.length} fields`, '#9faec1', 11)}
      ${text(14, 66, `${struct.layoutSource === 'mock' ? 'Demo layout' : struct.layoutSource} · ${context}`, '#9faec1', 11)}
      ${text(14, 84, shorten(record.filter || record.kindFilters.map((kind) => fieldKindLabels[kind]).join(' / ') || 'All fields'), '#a59ae8', 10)}
      ${rows.map((row, index) => {
        const indent = Math.min(row.depth, 6) * 10, x = 14 + indent;
        return `<g transform="translate(0,${94 + index * 48})"><title>${escapeXml(`${row.name}: ${row.detail}`)}</title>
          <path d="M ${indent} 0 H 340" stroke="#2d3a4b"/>${row.padding ? '<rect x="1" y="1" width="338" height="47" fill="#352c24"/>' : ''}
          ${row.depth ? `<path d="M ${indent} 0 V 48" stroke="#54c5b4" fill="none"/>` : ''}
          ${text(x, 18, shorten((row.embedded ? '▾ ' : '') + row.name, 31 - Math.min(row.depth, 6) * 2), row.embedded ? '#70d3c2' : row.padding ? '#e2af71' : '#dce5ef')}${text(325, 18, row.kind, '#a59ae8', 10, 'end')}
          ${text(x, 36, shorten(row.detail, 43 - Math.min(row.depth, 6) * 2), '#a9b7c9', 11)}</g>`;
      }).join('')}
      ${text(14, node.height - 12, `${rows.length} visible rows · current view`, '#7e90a6', 10)}</g>`;
  }).join('');
  const root = byId.get(state.rootId)?.record.struct, context = dataset.compilation;
  const config = context?.configHeaders?.map((item) => item.sha256.slice(0, 12)).join(', ');
  const subtitle = `${dataset.architecture} · ${dataset.dataSource === 'mock' ? 'Demo data' : 'Clang'}${config ? ` · CONFIG ${config}` : ''} · ${graph.structs.length} type cards / ${graph.occurrences.size - graph.nodes.length} embedded / ${graph.relations.length} pointer links`;
  const subtitleLines = wrapWords(subtitle, Math.max(20, Math.floor((width - 56) / 7.2)));
  const extraHeader = Math.max(0, 70 + subtitleLines.length * 16 - 100);
  minY -= extraHeader; height += extraHeader;
  return { width, height, svg: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(root?.name ?? dataset.title)}">
<title>${escapeXml(dataset.title)}</title><desc>${escapeXml(JSON.stringify({ sourceFile: dataset.sourceFile, translationUnit: context?.translationUnit, configHeaders: context?.configHeaders, expanded: state.expanded, filters: state.filters, kindFilters: state.kindFilters, pages: state.pages }))}</desc>
<defs><marker id="pointer" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M 0 0 L 10 5 L 0 10 z" fill="#a59ae8"/></marker></defs>
<rect width="100%" height="100%" fill="#0c141e"/>
<g font-family="monospace">${text(28, 30, `Struct Map · ${root?.name ?? dataset.title}`, '#dce5ef', 19)}${subtitleLines.map((line, index) => text(28, 53 + index * 16, line, '#9faec1', 12)).join('')}
<g transform="translate(${-minX},${-minY})">${edges}${cards}</g>
${text(28, height - 38, 'Embedded members expand inside their parent · Arrows: pointer types', '#9faec1', 10)}
${text(28, height - 20, 'Expanded graph, including nodes outside the viewport', '#9faec1', 10)}</g></svg>` };
}

async function graphCanvas(image: ReturnType<typeof graphSvg>): Promise<HTMLCanvasElement> {
  const scale = Math.min(2, 8192 / image.width, 8192 / image.height, Math.sqrt(16_000_000 / (image.width * image.height)));
  if (scale < 0.2) throw new Error('The graph is too large for a detailed PNG. Choose SVG.');
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(image.width * scale); canvas.height = Math.ceil(image.height * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Cannot create an image canvas. Choose SVG.');
  const bitmap = new Image();
  await new Promise<void>((resolve, reject) => {
    bitmap.onload = () => resolve(); bitmap.onerror = () => reject(new Error('Image conversion failed. Choose SVG.'));
    bitmap.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(image.svg)}`;
  });
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}
export async function graphPng(image: ReturnType<typeof graphSvg>): Promise<string> { return (await graphCanvas(image)).toDataURL('image/png'); }
export async function graphPngBlob(image: ReturnType<typeof graphSvg>): Promise<Blob> {
  const canvas = await graphCanvas(image);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Cannot generate a PNG image. Try again or export SVG.')), 'image/png'));
}
