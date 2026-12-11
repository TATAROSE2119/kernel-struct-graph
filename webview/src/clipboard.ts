import type { StructDataset } from '../../shared/types';
import type { GraphState } from './graph/model';
import { graphSvg, graphPngBlob } from './exportGraph';
import type { ExportColors, ExportTheme } from './theme';

/** Called directly from a click so the clipboard write keeps user activation. */
export async function copyGraphImage(dataset: StructDataset, state: GraphState, theme: ExportTheme | ExportColors = 'dark'): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('Image clipboard is not supported in this environment. Use "Export Image" to save a PNG.');
  }
  const png = graphPngBlob(graphSvg(dataset, state, theme));
  // Some clients deny access before consuming the promised image data.
  // Keep a rejected render from becoming an unhandled rejection in that case.
  void png.catch(() => undefined);
  const item = new ClipboardItem({ 'image/png': png });
  // Start the write before waiting for PNG encoding, while still in the click.
  await navigator.clipboard.write([item]);
}

export function clipboardError(error: unknown): string {
  if (error instanceof Error && ['NotAllowedError', 'SecurityError'].includes(error.name)) {
    return 'Cannot access the image clipboard. Click the graph and try again, or use "Export Image" to save a PNG.';
  }
  return `Copy failed: ${error instanceof Error ? error.message : String(error)}`;
}
