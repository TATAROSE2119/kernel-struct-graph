import { formatBits } from '../../shared/layout';
import type { StructDataset } from '../../shared/types';
import { getVisibleGraph, type GraphState } from './graph/model';
import { nodeContent } from './graph/nodeContent';
import { fieldKindLabels } from './graph/fieldKinds';

const escapeXml = (value: unknown) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!);
const shorten = (value: string, max = 43) => value.length > max ? value.slice(0, max - 1) + '…' : value;
const text = (x: number, y: number, value: unknown, color = '#dce5ef', size = 12, anchor: 'start' | 'end' = 'start') => `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" text-anchor="${anchor}">${escapeXml(value)}</text>`;

/** Render the whole reachable graph, independent of the viewport and DOM clipping. */
export function graphSvg(dataset: StructDataset, state: GraphState): { svg: string; width: number; height: number } {
  const graph = getVisibleGraph(dataset, state);
  if (!graph.structs.length) throw new Error('There are no structures to export.');
  const nodes = graph.structs.map((record, index) => {
    const view = state.views[record.id] ?? 'fields';
    const content = nodeContent(record, view, state.pages[record.id], state.filters[record.id], state.kindFilters[record.id]);
    const layout = view === 'layout' && content.segments.length > 0;
    const rows = view === 'collapsed' ? [] : layout ? content.segments.map((segment) => ({
      id: segment.field?.id, name: segment.field?.name ?? 'Padding',
      detail: `${formatBits(segment.offsetBits)}  →  ${formatBits(segment.sizeBits)}`,
      kind: segment.field ? fieldKindLabels[segment.field.kind] : 'padding', padding: segment.kind === 'padding',
    })) : content.fields.map((field) => ({ id: field.id, name: field.name, detail: field.type, kind: fieldKindLabels[field.kind], padding: false }));
    const position = state.positions[record.id] ?? { x: index * 420, y: 0 };
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) throw new Error('Invalid node position. Run Auto Layout first.');
    return { record, content, rows, view, ...position, height: 126 + rows.length * 48 };
  });
  const byId = new Map(nodes.map((node) => [node.record.id, node]));
  const controlX = graph.relations.flatMap((relation) => {
    const x1 = byId.get(relation.source)!.x + 340, x2 = byId.get(relation.target)!.x;
    const bend = Math.max(50, Math.abs(x2 - x1) / 2);
    return [x1 + bend, x2 - bend];
  });
  const minX = Math.min(...nodes.map((node) => node.x), ...controlX) - 60;
  const minY = Math.min(...nodes.map((node) => node.y)) - 100;
  const width = Math.ceil(Math.max(...nodes.map((node) => node.x + 340), ...controlX) - minX + 60);
  const height = Math.ceil(Math.max(...nodes.map((node) => node.y + node.height)) - minY + 70);
  if (width > 1_000_000 || height > 1_000_000) throw new Error('The graph is too spread out. Run Auto Layout before exporting.');
  const edges = graph.relations.map((relation) => {
    const from = byId.get(relation.source)!;
    const to = byId.get(relation.target)!;
    const row = from.rows.findIndex((item) => item.id === relation.field.id);
    const x1 = from.x + 340, y1 = from.y + (row < 0 ? 66 : 109 + row * 48);
    const x2 = to.x, y2 = to.y + 32;
    const embedded = relation.field.relationKind === 'embedded' || (!relation.field.relationKind && ['embedded', 'union', 'array'].includes(relation.field.kind));
    const color = embedded ? '#54c5b4' : '#a59ae8';
    const bend = Math.max(50, Math.abs(x2 - x1) / 2);
    return `<g><title>${escapeXml(`${from.record.name}.${relation.field.name} → ${to.record.name}`)}</title><path d="M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}" stroke="${color}" stroke-width="2" fill="none" ${embedded ? '' : 'stroke-dasharray="6 5"'} marker-end="url(#${embedded ? 'embedded' : 'pointer'})"/>${text(x1 + 8, y1 - 8, shorten(relation.field.name, 24), color, 11)}</g>`;
  }).join('');
  const cards = nodes.map((node) => {
    const { record, rows, content, view } = node;
    const context = view === 'collapsed' ? 'Collapsed' : `${view === 'layout' ? 'Layout' : 'Fields'} · ${content.page + 1}/${content.totalPages} · ${content.totalRows} rows`;
    return `<g transform="translate(${node.x},${node.y})"><title>${escapeXml(`${record.recordKind ?? 'struct'} ${record.name}`)}</title>
      <rect width="340" height="${node.height}" rx="9" fill="#17212d" stroke="${record.id === state.rootId ? '#54c5b4' : '#465367'}" stroke-width="1.5"/>
      ${text(14, 25, `${record.recordKind ?? 'struct'} ${shorten(record.name, 33)}`, '#70d3c2', 15)}
      ${text(14, 46, `${formatBits(record.sizeBits)} · align ${formatBits(record.alignBits)} · ${record.fields.length} fields`, '#9faec1', 11)}
      ${text(14, 66, `${record.layoutSource === 'mock' ? 'Demo layout' : record.layoutSource} · ${context}`, '#9faec1', 11)}
      ${text(14, 84, shorten(state.filters[record.id] || (state.kindFilters[record.id] ?? []).map((kind) => fieldKindLabels[kind]).join(' / ') || 'All fields'), '#a59ae8', 10)}
      ${rows.map((row, index) => `<g transform="translate(0,${94 + index * 48})"><title>${escapeXml(`${row.name}: ${row.detail}`)}</title>
        <path d="M 0 0 H 340" stroke="#2d3a4b"/>${row.padding ? '<rect x="1" y="1" width="338" height="47" fill="#352c24"/>' : ''}
        ${text(14, 18, shorten(row.name, 31), row.padding ? '#e2af71' : '#dce5ef')}${text(325, 18, row.kind, '#a59ae8', 10, 'end')}
        ${text(14, 36, shorten(row.detail), '#a9b7c9', 11)}</g>`).join('')}
      ${text(14, node.height - 12, `${rows.length} visible rows · current view`, '#7e90a6', 10)}</g>`;
  }).join('');
  const root = byId.get(state.rootId)?.record;
  const context = dataset.compilation;
  const config = context?.configHeaders?.map((item) => item.sha256.slice(0, 12)).join(', ');
  const subtitle = `${dataset.architecture} · ${dataset.dataSource === 'mock' ? 'Demo data' : 'Clang'}${config ? ` · CONFIG ${config}` : ''} · ${graph.structs.length} types / ${graph.relations.length} relations`;
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(root?.name ?? dataset.title)}">
<title>${escapeXml(dataset.title)}</title><desc>${escapeXml(JSON.stringify({ sourceFile: dataset.sourceFile, translationUnit: context?.translationUnit, configHeaders: context?.configHeaders, filters: state.filters, kindFilters: state.kindFilters, pages: state.pages }))}</desc>
<defs>${['embedded', 'pointer'].map((id, index) => `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M 0 0 L 10 5 L 0 10 z" fill="${index ? '#a59ae8' : '#54c5b4'}"/></marker>`).join('')}</defs>
<rect width="100%" height="100%" fill="#0c141e"/>
<g font-family="monospace">${text(28, 30, `Struct Map · ${root?.name ?? dataset.title}`, '#dce5ef', 19)}${text(28, 53, subtitle, '#9faec1', 12)}
<g transform="translate(${-minX},${-minY})">${edges}${cards}</g>
${text(28, height - 38, 'Solid: embedded by value · Dashed: pointer declaration', '#9faec1', 10)}
${text(28, height - 20, 'Expanded graph, including nodes outside the viewport', '#9faec1', 10)}</g></svg>`;
  return { svg, width, height };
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

export async function graphPng(image: ReturnType<typeof graphSvg>): Promise<string> {
  return (await graphCanvas(image)).toDataURL('image/png');
}

export async function graphPngBlob(image: ReturnType<typeof graphSvg>): Promise<Blob> {
  const canvas = await graphCanvas(image);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error('Cannot generate a PNG image. Try again or export SVG.'));
  }, 'image/png'));
}
