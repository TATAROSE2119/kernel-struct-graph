import { describe, expect, it } from 'vitest';
import { mockDataset } from '../../shared/mockData';
import { createGraphState, embeddedOccurrenceId, expandOneLevel, toggleRelation } from '../../webview/src/graph/model';
import { graphSvg } from '../../webview/src/exportGraph';
import { embeddedDataset } from '../fixtures/embeddedDataset';

describe('portable graph image export', () => {
  it('includes the entire reachable graph outside the viewport, with escaped source text and pointer edges', () => {
    const dataset = structuredClone(mockDataset);
    dataset.structs.find((record) => record.id === dataset.rootId)!.name = 'unsafe<&"';
    const state = createGraphState(dataset);
    state.positions = Object.fromEntries(dataset.structs.map((record, index) => [record.id, { x: index * 900 - 200, y: index * 500 }]));
    state.viewport = { x: -99999, y: -99999, zoom: 0.15 };
    const image = graphSvg(dataset, state);
    expect(image.width).toBeGreaterThan(1000);
    expect(image.svg).toContain('unsafe&lt;&amp;&quot;');
    expect(image.svg).not.toContain('unsafe<&"');
    expect(image.svg).toContain('device_driver');
    expect(image.svg).toContain('bus_type');
    expect(image.svg).toContain('stroke-dasharray="6 5"');
    expect(image.svg).not.toContain('foreignObject');
  });
  it('exports inline layout and hides filtered subtrees while retaining their state', () => {
    const state = createGraphState(mockDataset);
    state.views[mockDataset.rootId] = 'layout';
    state.views[embeddedOccurrenceId(mockDataset.rootId, 'driver')] = 'layout';
    const layout = graphSvg(mockDataset, state).svg;
    expect(layout).toContain('Padding');
    state.views[mockDataset.rootId] = 'fields';
    state.filters[mockDataset.rootId] = 'no-matching-field';
    const filtered = graphSvg(mockDataset, state).svg;
    expect(filtered).toContain('0 visible rows');
    expect(filtered).not.toContain('<title>struct bus_type</title>');
    expect(filtered).not.toContain('marker-end');
    state.views[mockDataset.rootId] = 'collapsed';
    expect(graphSvg(mockDataset, state).svg).toContain('Collapsed');
  });

  it('exports duplicate embedded paths inside one parent and draws only pointer links to shared target types', () => {
    let state = expandOneLevel(embeddedDataset, createGraphState(embeddedDataset), 'parent', ['left', 'right']);
    const before = graphSvg(embeddedDataset, state).svg;
    expect(before).toContain('left: leaf'); expect(before).toContain('right: leaf');
    expect(before).not.toContain('marker-end=');
    state = toggleRelation(embeddedDataset, state, embeddedOccurrenceId('parent', 'left'), 'next');
    state = toggleRelation(embeddedDataset, state, embeddedOccurrenceId('parent', 'right'), 'next');
    const image = graphSvg(embeddedDataset, state).svg;
    expect(image.match(/marker-end=/g)).toHaveLength(2);
    expect(image.match(/<title>struct leaf<\/title>/g)).toHaveLength(1);
    expect(image).toContain('parent.left.next → leaf');
    expect(image).toContain('parent.right.next → leaf');
    expect(image).not.toContain('id="embedded"');
  });

  it('exports local and cumulative offsets without fabricating flexible array storage', () => {
    const state = expandOneLevel(embeddedDataset, createGraphState(embeddedDataset), 'parent', ['right', 'tail', 'choice']);
    state.views.parent = 'layout';
    const image = graphSvg(embeddedDataset, state).svg;
    expect(image).toContain('Local 8 B · Root 24 B · Size 8 B');
    expect(image).toContain('Local 8 B · Root unknown · Size 8 B');
    expect(image).toContain('flexible count unknown');
    expect(image).toContain('96 B · align 8 B');
  });

  it('wraps context labels to the available export width while preserving complete source text', () => {
    const dataset = { ...embeddedDataset, architecture: 'x86_64-unknown-linux-gnu · 64-bit · a long configuration label with generated headers' };
    const state = createGraphState(dataset);
    const image = graphSvg(dataset, state);
    expect(image.svg).toContain('configuration');
    expect(image.svg.match(/font-size="12" text-anchor="start"/g)!.length).toBeGreaterThan(1);
    expect(image.svg).not.toContain('53" fill="#9faec1" font-size="12" text-anchor="start">' + dataset.architecture);
  });

  it('supports high-contrast light theme SVG export matching canvas layout details', () => {
    const state = createGraphState(mockDataset);
    state.views[mockDataset.rootId] = 'layout';
    state.views[embeddedOccurrenceId(mockDataset.rootId, 'driver')] = 'layout';
    const image = graphSvg(mockDataset, state, 'light');
    expect(image.svg).toContain('fill="#f6f8fa"');
    expect(image.svg).toContain('fill="#ffffff"');
    expect(image.svg).toContain('stroke="#5b4bc4"');
    expect(image.svg).toContain('fill="#945b04"');
    expect(image.svg).toContain('ROOT TYPE');
    expect(image.svg).toContain('POINTER TARGET TYPE');
    expect(image.svg).toContain('Storage range');
    expect(image.svg).toContain('url(#pad-row)');
    expect(image.svg).toContain('url(#pad-strip)');
    expect(image.svg).toContain('End of record');
    expect(image.svg).toContain('Padding within this type');
    expect(image.svg).toContain('driver.bus · Pointer');
    expect(image.svg).toContain('url(#canvas-grid)');
  });
});
