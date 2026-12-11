import { computeMemoryLayout, formatBits } from '../../shared/layout';
import type { FieldKind, StructDataset, StructField } from '../../shared/types';
import { fieldHandleId, fieldRelationKind, getVisibleGraph, summaryHandleId, type GraphState, type RecordProjection } from './graph/model';
import { CARD_WIDTH, computeEdgeLanes } from './graph/layout';
import { fieldKindLabels } from './graph/fieldKinds';
import { defaultExportPalettes, type ExportColors, type ExportTheme } from './theme';

const UI_FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei', sans-serif";
const MONO_FONT = "'SFMono-Regular', Consolas, 'Liberation Mono', monospace";

const escapeXml = (value: unknown) => String(value ?? '')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!);

const shorten = (value: string, max = 43) => (value.length > max ? `${value.slice(0, Math.max(1, max - 1))}…` : value);

const text = (
  x: number,
  y: number,
  value: unknown,
  color = '#d7dfeb',
  size = 12,
  anchor: 'start' | 'middle' | 'end' = 'start',
  options?: { font?: 'ui' | 'mono'; weight?: number; letterSpacing?: number },
) => {
  const fontAttr = options?.font === 'ui' ? ` font-family="${UI_FONT}"` : options?.font === 'mono' ? ` font-family="${MONO_FONT}"` : '';
  const weightAttr = options?.weight ? ` font-weight="${options.weight}"` : '';
  const spacingAttr = options?.letterSpacing ? ` letter-spacing="${options.letterSpacing}"` : '';
  return `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" text-anchor="${anchor}"${fontAttr}${weightAttr}${spacingAttr}>${escapeXml(value)}</text>`;
};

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

function kindColor(kind: FieldKind, palette: ExportColors, defaultColor: string): string {
  switch (kind) {
    case 'pointer': return palette.pointer;
    case 'embedded': return palette.embedded;
    case 'function-pointer': return palette.fnPointer;
    case 'array': return palette.array;
    default: return defaultColor;
  }
}

function kindLabelText(field: StructField): string {
  const suffix = field.pointerDepth && field.pointerDepth > 1
    ? ` ×${field.pointerDepth}`
    : field.arrayLength !== undefined
      ? `[${field.arrayLength}]`
      : field.flexibleArray
        ? ' (flexible)'
        : '';
  return `${fieldKindLabels[field.kind]}${suffix}`;
}

function smoothStepEdge(x1: number, y1: number, x2: number, y2: number, detourY: number, centerX?: number, labelOffsetY = 0): {
  path: string; labelX: number; labelY: number; extraX: number[]; extraY: number[];
} {
  if (x2 >= x1 + 28) {
    const midX = centerX !== undefined ? Math.max(x1 + 14, Math.min(x2 - 14, centerX)) : (x1 + x2) / 2;
    const dy = y2 - y1;
    if (Math.abs(dy) < 2) {
      return { path: `M ${x1} ${y1} L ${x2} ${y2}`, labelX: midX, labelY: y1 + labelOffsetY, extraX: [], extraY: [] };
    }
    const r = Math.min(10, Math.abs(dy) / 2, Math.abs(midX - x1) / 2, Math.abs(x2 - midX) / 2);
    const sy = dy > 0 ? 1 : -1;
    const path = [
      `M ${x1} ${y1}`,
      `L ${midX - r} ${y1}`,
      `Q ${midX} ${y1} ${midX} ${y1 + sy * r}`,
      `L ${midX} ${y2 - sy * r}`,
      `Q ${midX} ${y2} ${midX + r} ${y2}`,
      `L ${x2} ${y2}`,
    ].join(' ');
    return { path, labelX: midX, labelY: (y1 + y2) / 2 + labelOffsetY, extraX: [], extraY: [] };
  }

  // Backward or self-referential pointer edge: clean orthogonal detour with rounded corners.
  const outX = x1 + 26;
  const inX = x2 - 26;
  const r = 8;
  const turn1 = detourY > y1 ? 1 : -1;
  const turn2 = y2 > detourY ? 1 : -1;
  const r1 = Math.min(r, Math.abs(detourY - y1) / 2);
  const r2 = Math.min(r, Math.abs(y2 - detourY) / 2);
  const path = [
    `M ${x1} ${y1}`,
    `L ${outX - r1} ${y1}`,
    `Q ${outX} ${y1} ${outX} ${y1 + turn1 * r1}`,
    `L ${outX} ${detourY - turn1 * r1}`,
    `Q ${outX} ${detourY} ${outX - r1} ${detourY}`,
    `L ${inX + r2} ${detourY}`,
    `Q ${inX} ${detourY} ${inX} ${detourY + turn2 * r2}`,
    `L ${inX} ${y2 - turn2 * r2}`,
    `Q ${inX} ${y2} ${inX + r2} ${y2}`,
    `L ${x2} ${y2}`,
  ].join(' ');
  return {
    path,
    labelX: (outX + inX) / 2,
    labelY: detourY,
    extraX: [outX, inX],
    extraY: [detourY],
  };
}

interface RenderContext {
  palette: ExportColors;
  availableTypes: Set<string>;
  handles: Map<string, number>;
  sourceDots: number[];
  clipDefs: string[];
  nextClipId: () => number;
}

function renderRecordBody(record: RecordProjection, startY: number, indent: number, depth: number, ctx: RenderContext): { svg: string; endY: number } {
  const { palette, availableTypes, handles } = ctx;
  const { struct, view, content, expanded, filter, kindFilters } = record;
  const parts: string[] = [];
  let y = startY;
  const x0 = indent;
  const width = CARD_WIDTH - indent;
  const padX = depth > 0 ? 10 : 12;

  if (view === 'collapsed') {
    parts.push(`<line x1="${x0}" y1="${y}" x2="${CARD_WIDTH}" y2="${y}" stroke="${palette.rowDivider}"/>`);
    parts.push(text(x0 + 14, y + 22, `Fields: ${struct.fields.length} · Expanded: ${expanded.length} · Collapsed`, palette.muted, 10, 'start', { font: 'ui' }));
    return { svg: parts.join(''), endY: y + 34 };
  }

  // Tab bar matching `.node-tabs`
  const tabH = 29;
  parts.push(`<rect x="${x0}" y="${y}" width="${width}" height="${tabH}" fill="${palette.canvas}"/>`);
  parts.push(`<line x1="${x0}" y1="${y}" x2="${CARD_WIDTH}" y2="${y}" stroke="${palette.rowDivider}"/>`);
  parts.push(`<line x1="${x0}" y1="${y + tabH}" x2="${CARD_WIDTH}" y2="${y + tabH}" stroke="${palette.rowDivider}"/>`);
  const fieldsTabX = x0 + padX;
  const layoutTabX = fieldsTabX + 64;
  const fieldsActive = view === 'fields';
  const layoutActive = view === 'layout';
  parts.push(`<text x="${fieldsTabX}" y="${y + 18}" font-family="${UI_FONT}" font-size="10" fill="${fieldsActive ? palette.text : palette.muted}">Fields<tspan dx="4" font-size="9" fill="${palette.muted}">${struct.fields.length}</tspan></text>`);
  parts.push(text(layoutTabX, y + 18, 'Memory Layout', layoutActive ? palette.text : palette.muted, 10, 'start', { font: 'ui' }));
  if (fieldsActive) {
    parts.push(`<rect x="${fieldsTabX}" y="${y + tabH - 2}" width="48" height="2" fill="${palette.accent}"/>`);
  } else if (layoutActive) {
    parts.push(`<rect x="${layoutTabX}" y="${y + tabH - 2}" width="72" height="2" fill="${palette.accent}"/>`);
  }
  y += tabH;

  // Compact active filter indicator (only shown when filters or search are active)
  if (filter || kindFilters.length) {
    const filterH = 25;
    const summary = [
      kindFilters.length ? kindFilters.map((kind) => fieldKindLabels[kind]).join(' · ') : undefined,
      filter ? `"${filter}"` : undefined,
    ].filter(Boolean).join(' · ');
    parts.push(`<rect x="${x0}" y="${y}" width="${width}" height="${filterH}" fill="${palette.cardFill}"/>`);
    parts.push(`<line x1="${x0}" y1="${y + filterH}" x2="${CARD_WIDTH}" y2="${y + filterH}" stroke="${palette.rowDivider}"/>`);
    parts.push(text(x0 + padX, y + 16, shorten(`Filtered: ${summary}`, Math.max(18, Math.floor((width - 24) / 6))), palette.accent, 9.5, 'start', { font: 'ui' }));
    y += filterH;
  }

  const layout = computeMemoryLayout(struct);
  const hasLayout = view === 'layout' && layout.complete;
  const expandable = new Set(struct.fields.filter((field) => field.targetStructId && availableTypes.has(field.targetStructId)).map((field) => field.id));
  const nested = record.fieldPath.length > 0;

  if (hasLayout) {
    // Storage range proportional memory strip
    if (struct.recordKind !== 'union' && (struct.sizeBits ?? 0) > 0) {
      const stripX = x0 + padX;
      const stripW = width - padX * 2;
      const stripY = y + 23;
      const stripH = 18;
      const clipId = `strip-clip-${ctx.nextClipId()}`;
      ctx.clipDefs.push(`<clipPath id="${clipId}"><rect x="${stripX}" y="${stripY}" width="${stripW}" height="${stripH}" rx="3"/></clipPath>`);
      parts.push(text(stripX, y + 15, 'Storage range', palette.muted, 9, 'start', { font: 'ui' }));
      parts.push(text(stripX + stripW, y + 15, `0 → ${formatBits(struct.sizeBits)}`, palette.muted, 9, 'end', { font: 'mono' }));
      parts.push(`<rect x="${stripX}" y="${stripY}" width="${stripW}" height="${stripH}" rx="3" fill="${palette.canvas}" stroke="${palette.rowDivider}"/>`);
      const segments = layout.segments.map((segment) => {
        const segX = stripX + (stripW * segment.offsetBits) / struct.sizeBits!;
        const segW = Math.max(1.5, (stripW * segment.sizeBits) / struct.sizeBits!);
        const fill = segment.kind === 'padding'
          ? 'url(#pad-strip)'
          : segment.field!.kind === 'pointer'
            ? palette.stripPointer
            : segment.field!.kind === 'embedded'
              ? palette.stripEmbedded
              : segment.field!.kind === 'function-pointer'
                ? palette.stripFnPointer
                : palette.stripScalar;
        return `<rect x="${segX.toFixed(2)}" y="${stripY}" width="${segW.toFixed(2)}" height="${stripH}" fill="${fill}" stroke="${palette.cardFill}" stroke-width="1"/>`;
      }).join('');
      parts.push(`<g clip-path="url(#${clipId})">${segments}</g>`);
      y += 50;
    }

    // Column header bar
    const colH = 24;
    const offsetColX = x0 + padX;
    const rootColX = nested ? offsetColX + 46 : offsetColX;
    const memberColX = nested ? rootColX + 46 : offsetColX + 64;
    const sizeColX = CARD_WIDTH - 24;
    parts.push(`<rect x="${x0}" y="${y}" width="${width}" height="${colH}" fill="${palette.canvas}"/>`);
    parts.push(text(offsetColX, y + 15, nested ? 'LOCAL' : 'OFFSET', palette.muted, 8, 'start', { font: 'mono', letterSpacing: 1 }));
    if (nested) parts.push(text(rootColX, y + 15, 'ROOT', palette.muted, 8, 'start', { font: 'mono', letterSpacing: 1 }));
    parts.push(text(memberColX, y + 15, 'MEMBER', palette.muted, 8, 'start', { font: 'mono', letterSpacing: 1 }));
    parts.push(text(sizeColX, y + 15, 'SIZE', palette.muted, 8, 'end', { font: 'mono', letterSpacing: 1 }));
    y += colH;

    // Layout rows
    const memberMaxChars = Math.max(10, Math.floor((sizeColX - memberColX - 42) / 6.2));
    for (const row of record.rows) {
      const segment = row.segment!;
      const field = row.field;
      const rowH = 34;
      const rootOffset = record.baseOffsetBits === undefined ? undefined : record.baseOffsetBits + segment.offsetBits;
      const detail = `${nested ? 'Local ' : 'Offset '}${formatBits(segment.offsetBits)}${nested ? ` · Root ${formatBits(rootOffset)}` : ''} · Size ${formatBits(segment.sizeBits)}`;
      const isEmbedded = !!field && fieldRelationKind(field) === 'embedded';
      const isExpandable = !!field && expandable.has(field.id);
      const isExpanded = !!field && expanded.includes(field.id);
      if (field && isExpandable && !isEmbedded) {
        handles.set(fieldHandleId(record.id, field.id), y + rowH / 2);
      }

      parts.push(`<g><title>${escapeXml(`${field?.name ?? 'Padding'}: ${detail}`)}</title>`);
      if (!field) {
        parts.push(`<rect x="${x0}" y="${y}" width="${width}" height="${rowH}" fill="url(#pad-row)"/>`);
      }
      parts.push(`<line x1="${x0}" y1="${y + rowH}" x2="${CARD_WIDTH}" y2="${y + rowH}" stroke="${palette.rowDivider}"/>`);
      parts.push(text(offsetColX, y + 20, formatBits(segment.offsetBits), palette.muted, 9, 'start', { font: 'mono' }));
      if (nested) {
        parts.push(text(rootColX, y + 20, formatBits(rootOffset), palette.embedded, 9, 'start', { font: 'mono' }));
      }
      const memberColor = field ? kindColor(field.kind, palette, palette.text) : palette.paddingText;
      parts.push(text(memberColX, y + 20, shorten(field?.name ?? 'Padding', memberMaxChars), memberColor, 10, 'start', { font: 'mono' }));
      parts.push(text(sizeColX, y + 20, formatBits(segment.sizeBits), palette.muted, 9, 'end', { font: 'mono' }));
      if (isExpandable) {
        const glyph = isEmbedded ? (isExpanded ? '▾' : '▸') : (isExpanded ? '−' : '→');
        parts.push(text(CARD_WIDTH - 11, y + 21, glyph, isEmbedded ? palette.embedded : palette.accent, 11, 'middle', { font: 'mono' }));
        if (!isEmbedded && isExpanded) {
          ctx.sourceDots.push(y + rowH / 2);
        }
      }
      parts.push('</g>');
      y += rowH;

      if (row.child) {
        const rendered = renderEmbeddedSection(row.child, y, indent, depth + 1, ctx);
        parts.push(rendered.svg);
        y = rendered.endY;
      }
    }

    if (!content.totalRows) {
      parts.push(text(x0 + padX, y + 20, 'No matching fields · 0 visible rows', palette.muted, 10, 'start', { font: 'ui' }));
      y += 32;
    }

    // End of record
    parts.push(text(x0 + padX, y + 18, 'End of record', palette.muted, 9, 'start', { font: 'ui' }));
    parts.push(text(CARD_WIDTH - padX, y + 18, formatBits(struct.sizeBits), palette.muted, 9, 'end', { font: 'mono' }));
    y += 28;

    if (struct.recordKind === 'union') {
      parts.push(text(x0 + padX, y + 14, 'Union members share storage offsets.', palette.muted, 9, 'start', { font: 'ui' }));
      y += 24;
    }
  } else {
    if (view === 'layout') {
      parts.push(text(x0 + padX, y + 18, 'Layout unknown. Field relationships remain available.', palette.muted, 9.5, 'start', { font: 'ui' }));
      y += 28;
    }
    if (struct.incomplete) {
      parts.push(text(x0 + padX, y + 18, 'Forward declaration only. Size and layout are unknown.', palette.muted, 9.5, 'start', { font: 'ui' }));
      y += 28;
    }

    // Fields list matching `.field-row`
    for (const row of record.rows) {
      const field = row.field;
      if (!field) continue;
      const rowH = 42;
      const isEmbedded = fieldRelationKind(field) === 'embedded';
      const isExpandable = expandable.has(field.id);
      const isExpanded = expanded.includes(field.id);
      if (isExpandable && !isEmbedded) {
        handles.set(fieldHandleId(record.id, field.id), y + rowH / 2);
      }

      const symbolX = x0 + padX + 7;
      const contentX = x0 + padX + 22;
      const rightEdge = isExpandable && !isEmbedded ? CARD_WIDTH - 36 : CARD_WIDTH - padX;
      const label = kindLabelText(field);
      const maxNameChars = Math.max(10, Math.floor((rightEdge - contentX - label.length * 5.4 - 8) / 6.6));
      const maxTypeChars = Math.max(14, Math.floor((rightEdge - contentX) / 5.7));
      const symColor = kindColor(field.kind, palette, palette.muted);
      const symbol = isExpandable && isEmbedded
        ? (isExpanded ? '▾' : '▸')
        : field.kind === 'function-pointer'
          ? 'ƒ'
          : field.kind === 'pointer'
            ? '*'
            : '·';

      parts.push(`<g><title>${escapeXml(`${field.name}: ${field.type}`)}</title>`);
      parts.push(`<line x1="${x0}" y1="${y + rowH}" x2="${CARD_WIDTH}" y2="${y + rowH}" stroke="${palette.rowDivider}"/>`);
      parts.push(text(symbolX, y + 25, symbol, symColor, field.kind === 'scalar' ? 14 : 13, 'middle', { font: 'mono' }));
      parts.push(text(contentX, y + 17, shorten(field.name, maxNameChars), palette.text, 11, 'start', { font: 'mono' }));
      parts.push(text(rightEdge, y + 16, label, symColor, 8.5, 'end', { font: 'ui' }));
      parts.push(text(contentX, y + 32, shorten(field.type, maxTypeChars), palette.muted, 9.5, 'start', { font: 'mono' }));

      if (isExpandable && !isEmbedded) {
        const btnX = CARD_WIDTH - 30;
        const btnY = y + 11;
        parts.push(`<rect x="${btnX}" y="${btnY}" width="19" height="19" rx="4" fill="${isExpanded ? 'none' : palette.accentBg}" stroke="${isExpanded ? palette.cardBorder : palette.accentBorder}"/>`);
        parts.push(text(btnX + 9.5, btnY + 13.5, isExpanded ? '−' : '→', isExpanded ? palette.muted : palette.accent, 11, 'middle', { font: 'mono' }));
        if (isExpanded) {
          ctx.sourceDots.push(y + rowH / 2);
        }
      }
      parts.push('</g>');
      y += rowH;

      if (row.child) {
        const rendered = renderEmbeddedSection(row.child, y, indent, depth + 1, ctx);
        parts.push(rendered.svg);
        y = rendered.endY;
      }
    }

    if (!content.totalRows) {
      parts.push(text(x0 + padX, y + 22, 'No matching fields · 0 visible rows', palette.muted, 10, 'start', { font: 'ui' }));
      y += 34;
    }
  }

  // Pager row when multi-page (matching `.node-pager`)
  if (content.totalPages > 1) {
    const pagerH = 30;
    parts.push(`<line x1="${x0}" y1="${y}" x2="${CARD_WIDTH}" y2="${y}" stroke="${palette.rowDivider}"/>`);
    parts.push(`<rect x="${x0 + padX}" y="${y + 5}" width="20" height="20" rx="4" fill="none" stroke="${palette.cardBorder}" opacity="${content.page === 0 ? 0.4 : 1}"/>`);
    parts.push(text(x0 + padX + 10, y + 18.5, '‹', palette.accent, 12, 'middle', { font: 'ui' }));
    parts.push(text(x0 + width / 2, y + 18, `${content.page + 1} / ${content.totalPages} · ${content.totalRows} items`, palette.muted, 9.5, 'middle', { font: 'mono' }));
    parts.push(`<rect x="${CARD_WIDTH - padX - 20}" y="${y + 5}" width="20" height="20" rx="4" fill="none" stroke="${palette.cardBorder}" opacity="${content.page === content.totalPages - 1 ? 0.4 : 1}"/>`);
    parts.push(text(CARD_WIDTH - padX - 10, y + 18.5, '›', palette.accent, 12, 'middle', { font: 'ui' }));
    y += pagerH;
  }

  // Padding summary bar for layout view (matching `.padding-total`)
  if (view === 'layout') {
    const padH = 30;
    parts.push(`<line x1="${x0}" y1="${y}" x2="${CARD_WIDTH}" y2="${y}" stroke="${palette.rowDivider}"/>`);
    parts.push(`<text x="${x0 + padX}" y="${y + 19}" font-family="${UI_FONT}" font-size="9.5" fill="${palette.muted}">Padding within this type<tspan dx="6" font-family="${MONO_FONT}" fill="${palette.paddingText}">${escapeXml(formatBits(layout.paddingBits))}</tspan></text>`);
    y += padH;
  }

  return { svg: parts.join(''), endY: y };
}

function renderEmbeddedSection(record: RecordProjection, startY: number, parentIndent: number, depth: number, ctx: RenderContext): { svg: string; endY: number } {
  const { palette, handles } = ctx;
  const { struct } = record;
  const indent = depth === 1 ? 12 : depth <= 3 ? parentIndent + 8 : parentIndent;
  const width = CARD_WIDTH - indent;
  const padX = 10;
  const headerH = 66;
  handles.set(summaryHandleId(record.id), startY + 18);

  const body = renderRecordBody(record, startY + headerH, indent, depth, ctx);
  const totalH = body.endY - startY;
  const offsetText = record.template
    ? `Record element template · ${record.template.flexibleArray ? 'flexible count unknown' : record.template.arrayLength !== undefined ? `${record.template.arrayLength} elements` : 'array'}`
    : `Offset in outer type: ${formatBits(record.baseOffsetBits)}`;
  const maxTitleChars = Math.max(12, Math.floor((width - 24) / 6.6));
  const maxMetaChars = Math.max(16, Math.floor((width - 20) / 5.4));

  const svg = [
    `<g><title>${escapeXml(`${record.memberPath}: ${struct.name} · ${offsetText}`)}</title>`,
    `<rect x="${indent}" y="${startY}" width="${width}" height="${totalH}" fill="${palette.embeddedBg}"/>`,
    `<rect x="${indent}" y="${startY}" width="${depth > 3 ? 1 : 2}" height="${totalH}" fill="${palette.embeddedGuide}"/>`,
    `<text x="${indent + padX}" y="${startY + 18}" font-family="${MONO_FONT}" font-size="11"><tspan fill="${palette.muted}">${escapeXml(struct.recordKind ?? 'struct')} </tspan><tspan fill="${palette.embedded}" font-weight="600">${escapeXml(shorten(struct.name, maxTitleChars))}</tspan></text>`,
    text(indent + padX, startY + 32, shorten(record.memberPath, maxMetaChars), palette.text, 9, 'start', { font: 'mono' }),
    text(indent + padX, startY + 45, shorten(`${formatBits(struct.sizeBits)} · align ${formatBits(struct.alignBits)}`, maxMetaChars), palette.muted, 8.8, 'start', { font: 'mono' }),
    text(indent + padX, startY + 58, shorten(offsetText, maxMetaChars), palette.muted, 8.8, 'start', { font: 'mono' }),
    body.svg,
    `<line x1="${indent}" y1="${body.endY}" x2="${CARD_WIDTH}" y2="${body.endY}" stroke="${palette.rowDivider}"/>`,
    '</g>',
  ].join('');
  return { svg, endY: body.endY };
}

/** Export the same visible member tree as the canvas, including offscreen cards. */
export function graphSvg(dataset: StructDataset, state: GraphState, theme: ExportTheme | ExportColors = 'dark'): { svg: string; width: number; height: number } {
  const palette = typeof theme === 'string' ? defaultExportPalettes[theme] : theme;
  const graph = getVisibleGraph(dataset, state);
  if (!graph.nodes.length) throw new Error('There are no structures to export.');

  const availableTypes = new Set(dataset.structs.map((struct) => struct.id));
  const incomingTargets = new Set(graph.relations.map((relation) => relation.target));
  const clipDefs: string[] = [];
  let clipCounter = 0;
  const nextClipId = () => ++clipCounter;

  const nodes = graph.nodes.map((record, index) => {
    const position = state.positions[record.id] ?? { x: index * 490, y: 0 };
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) throw new Error('Invalid node position. Run Auto Layout first.');
    const handles = new Map<string, number>([[summaryHandleId(record.id), 40]]);
    const sourceDots: number[] = [];
    const headerH = 68;
    const body = renderRecordBody(record, headerH, 0, 0, { palette, availableTypes, handles, sourceDots, clipDefs, nextClipId });
    const height = Math.max(headerH + 20, body.endY);
    return { record, handles, sourceDots, bodySvg: body.svg, ...position, height };
  });

  const byId = new Map(nodes.map((node) => [node.record.id, node]));
  const maxNodeBottom = Math.max(...nodes.map((node) => node.y + node.height));
  const rawEdges = graph.relations.map((relation) => {
    const from = byId.get(relation.source)!;
    const to = byId.get(relation.target)!;
    return {
      relation,
      from,
      to,
      x1: from.x + CARD_WIDTH + 3,
      y1: from.y + (from.handles.get(relation.sourceHandle) ?? 40),
      x2: to.x - 4,
      y2: to.y + 40,
    };
  });
  const edgeLanes = computeEdgeLanes(rawEdges.map((item) => ({
    id: item.relation.id,
    source: item.relation.source,
    target: item.relation.target,
    sourceX: item.x1,
    sourceY: item.y1,
    targetX: item.x2,
    targetY: item.y2,
  })));
  let backwardIndex = 0;
  const routedEdges = rawEdges.map(({ relation, from, to, x1, y1, x2, y2 }) => {
    const detourY = maxNodeBottom + 32 + backwardIndex * 28;
    if (x2 < x1 + 28) backwardIndex += 1;
    const lane = edgeLanes.get(relation.id);
    const geom = smoothStepEdge(x1, y1, x2, y2, detourY, lane?.centerX, lane?.labelOffsetY ?? 0);
    const gap = x2 > x1 + 28 ? x2 - x1 - 4 : 180;
    const suffix = ' · Pointer';
    const maxMemberChars = Math.max(4, Math.min(12, Math.floor((gap - 12) / 5.9) - suffix.length));
    const shortMember = relation.memberPath.length > maxMemberChars
      ? `${relation.memberPath.slice(0, Math.max(1, maxMemberChars - 1))}…`
      : relation.memberPath;
    const labelText = `${shortMember}${suffix}`;
    const pillW = Math.min(gap, Math.round(labelText.length * 5.9 + 10));
    const pillH = 18;
    const minLabelX = x1 + pillW / 2 + 3;
    const maxLabelX = x2 - pillW / 2 - 3;
    const clampedLabelX = x2 > x1 + 28 && minLabelX <= maxLabelX
      ? Math.max(minLabelX, Math.min(maxLabelX, geom.labelX))
      : geom.labelX;
    return { relation, from, to, ...geom, labelX: clampedLabelX, labelText, pillW, pillH };
  });

  const edgeXs = routedEdges.flatMap((edge) => [...edge.extraX, edge.labelX - edge.pillW / 2, edge.labelX + edge.pillW / 2]);
  const edgeYs = routedEdges.flatMap((edge) => [...edge.extraY, edge.labelY - edge.pillH / 2, edge.labelY + edge.pillH / 2]);

  const minX = Math.min(...nodes.map((node) => node.x), ...edgeXs) - 48;
  let minY = Math.min(...nodes.map((node) => node.y), ...edgeYs) - 86;
  const maxX = Math.max(...nodes.map((node) => node.x + CARD_WIDTH), ...edgeXs) + 48;
  const maxY = Math.max(...nodes.map((node) => node.y + node.height), ...edgeYs) + 56;
  const width = Math.ceil(maxX - minX);
  let height = Math.ceil(maxY - minY);
  if (width > 1_000_000 || height > 1_000_000) throw new Error('The graph is too spread out. Run Auto Layout before exporting.');

  const cards = nodes.map((node, index) => {
    const { record, bodySvg } = node;
    const { struct } = record;
    const isRoot = record.id === state.rootId;
    const cardClipId = `card-clip-${index}`;
    clipDefs.push(`<clipPath id="${cardClipId}"><rect width="${CARD_WIDTH}" height="${node.height}" rx="9"/></clipPath>`);
    const sourceBadge = struct.layoutSource === 'mock' ? 'Demo' : struct.layoutSource;
    const badgeW = Math.max(32, Math.round(sourceBadge.length * 5.8 + 10));
    const badgeX = CARD_WIDTH - 12 - badgeW;
    const metaText = `${formatBits(struct.sizeBits)} · align ${formatBits(struct.alignBits)}`;
    const hasTargetHandle = incomingTargets.has(record.id);

    return `<g transform="translate(${node.x},${node.y})"><title>${escapeXml(`${struct.recordKind ?? 'struct'} ${struct.name}`)}</title>`
      + `<rect width="${CARD_WIDTH}" height="${node.height}" rx="9" fill="${palette.cardFill}" filter="url(#card-shadow)"/>`
      + `<g clip-path="url(#${cardClipId})">`
      + (isRoot ? `<rect x="0" y="0" width="${CARD_WIDTH}" height="2.5" fill="${palette.rootBorder}"/>` : '')
      + `<rect x="12" y="11" width="26" height="26" rx="5" fill="${palette.raised}" stroke="${palette.cardBorder}"/>`
      + text(25, 28, '{ }', palette.accent, 11, 'middle', { font: 'mono' })
      + text(46, 20, isRoot ? 'ROOT TYPE' : 'POINTER TARGET TYPE', palette.muted, 8, 'start', { font: 'mono', letterSpacing: 1.4 })
      + `<text x="46" y="36" font-family="${MONO_FONT}"><tspan fill="${palette.muted}" font-size="11">${escapeXml(struct.recordKind ?? 'struct')} </tspan><tspan fill="${palette.text}" font-size="13" font-weight="600">${escapeXml(shorten(struct.name, 26))}</tspan></text>`
      + text(46, 56, metaText, palette.muted, 10, 'start', { font: 'mono' })
      + `<rect x="${badgeX}" y="46" width="${badgeW}" height="15" rx="3" fill="${palette.warningBg}"/>`
      + text(badgeX + badgeW / 2, 56.5, sourceBadge, palette.paddingText, 9, 'middle', { font: 'mono' })
      + bodySvg
      + '</g>'
      + `<rect width="${CARD_WIDTH}" height="${node.height}" rx="9" fill="none" stroke="${isRoot ? palette.rootBorder : palette.cardBorder}" stroke-width="${isRoot ? 1.5 : 1}"/>`
      + (hasTargetHandle ? `<circle cx="0" cy="40" r="3.5" fill="${palette.accent}" stroke="${palette.cardFill}" stroke-width="2"/>` : '')
      + node.sourceDots.map((dotY) => `<circle cx="${CARD_WIDTH}" cy="${dotY}" r="3.5" fill="${palette.pointer}" stroke="${palette.cardFill}" stroke-width="2"/>`).join('')
      + '</g>';
  }).join('');

  const edges = routedEdges.map((edge) => {
    const title = `${edge.from.record.struct.name}.${edge.relation.memberPath} → ${edge.to.record.struct.name}`;
    return `<g><title>${escapeXml(title)}</title>`
      + `<path d="${edge.path}" stroke="${palette.pointer}" stroke-width="1.8" fill="none" stroke-dasharray="6 5" marker-end="url(#pointer)"/>`
      + `<rect x="${(edge.labelX - edge.pillW / 2).toFixed(1)}" y="${(edge.labelY - edge.pillH / 2).toFixed(1)}" width="${edge.pillW}" height="${edge.pillH}" rx="4" fill="${palette.canvas}"/>`
      + text(edge.labelX, edge.labelY + 3.5, edge.labelText, palette.pointer, 10, 'middle', { font: 'mono' })
      + '</g>';
  }).join('');

  const root = byId.get(state.rootId)?.record.struct;
  const context = dataset.compilation;
  const config = context?.configHeaders?.map((item) => item.sha256.slice(0, 12)).join(', ');
  const subtitle = `${dataset.architecture} · ${dataset.dataSource === 'mock' ? 'Demo data' : 'Clang'}${config ? ` · CONFIG ${config}` : ''} · ${graph.structs.length} type cards / ${graph.occurrences.size - graph.nodes.length} embedded / ${graph.relations.length} pointer links`;
  const subtitleLines = wrapWords(subtitle, Math.max(20, Math.floor((width - 56) / 7.2)));
  const extraHeader = Math.max(0, 68 + subtitleLines.length * 16 - 86);
  minY -= extraHeader;
  height += extraHeader;

  return {
    width,
    height,
    svg: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(root?.name ?? dataset.title)}">
<title>${escapeXml(dataset.title)}</title><desc>${escapeXml(JSON.stringify({ sourceFile: dataset.sourceFile, translationUnit: context?.translationUnit, configHeaders: context?.configHeaders, expanded: state.expanded, filters: state.filters, kindFilters: state.kindFilters, pages: state.pages }))}</desc>
<defs>
<pattern id="canvas-grid" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="11" cy="11" r="1" fill="${palette.grid}"/></pattern>
<pattern id="pad-row" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="${palette.cardFill}"/><rect width="4" height="8" fill="${palette.paddingFill}"/></pattern>
<pattern id="pad-strip" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="${palette.canvas}"/><rect width="2.5" height="5" fill="${palette.paddingStripe}"/></pattern>
<filter id="card-shadow" x="-8%" y="-8%" width="116%" height="120%"><feDropShadow dx="0" dy="3" stdDeviation="5" flood-color="${palette.shadow}" flood-opacity="${palette.shadowOpacity}"/></filter>
<marker id="pointer" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M 0 0 L 10 5 L 0 10 z" fill="${palette.pointer}"/></marker>
${clipDefs.join('\n')}
</defs>
<rect width="100%" height="100%" fill="${palette.canvas}"/>
<rect width="100%" height="100%" fill="url(#canvas-grid)"/>
<g font-family="${MONO_FONT}">${text(28, 30, `Struct Map · ${root?.name ?? dataset.title}`, palette.title, 18, 'start', { font: 'ui', weight: 600 })}${subtitleLines.map((line, index) => text(28, 53 + index * 16, line, palette.muted, 12, 'start')).join('')}
<g transform="translate(${-minX},${-minY})">${cards}${edges}</g>
${text(28, height - 30, '▸ Embedded members inline · --- Pointer reference · ● Function pointer', palette.muted, 10, 'start', { font: 'ui' })}
${text(28, height - 14, 'Expanded graph, including nodes outside the viewport', palette.muted, 10, 'start', { font: 'ui' })}</g></svg>`,
  };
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
