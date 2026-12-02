import { describe, expect, it } from 'vitest';
import { mockDataset } from '../../shared/mockData';
import { createGraphState } from '../../webview/src/graph/model';
import { graphSvg } from '../../webview/src/exportGraph';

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
  it('exports the selected layout, pagination and filters while keeping hidden-field relations', () => {
    const state = createGraphState(mockDataset);
    state.views[mockDataset.rootId] = 'layout';
    state.views['demo:device_driver'] = 'layout';
    const layout = graphSvg(mockDataset, state).svg;
    expect(layout).toContain('Padding');
    state.views[mockDataset.rootId] = 'fields';
    state.filters[mockDataset.rootId] = 'no-matching-field';
    const filtered = graphSvg(mockDataset, state).svg;
    expect(filtered).toContain('0 visible rows');
    expect(filtered).toContain('device_driver');
    expect(filtered).toContain('marker-end');
    state.views[mockDataset.rootId] = 'collapsed';
    expect(graphSvg(mockDataset, state).svg).toContain('Collapsed');
  });
});
