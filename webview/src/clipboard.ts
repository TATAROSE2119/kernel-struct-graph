import type { StructDataset } from '../../shared/types';
import type { GraphState } from './graph/model';
import { graphSvg, graphPngBlob } from './exportGraph';

/** Called directly from a click so the clipboard write keeps user activation. */
export async function copyGraphImage(dataset: StructDataset, state: GraphState): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('当前环境不支持图片剪贴板，请使用“导出图片”保存 PNG。');
  }
  const png = graphPngBlob(graphSvg(dataset, state));
  // Some clients deny access before consuming the promised image data.
  // Keep a rejected render from becoming an unhandled rejection in that case.
  void png.catch(() => undefined);
  const item = new ClipboardItem({ 'image/png': png });
  // Start the write before waiting for PNG encoding, while still in the click.
  await navigator.clipboard.write([item]);
}

export function clipboardError(error: unknown): string {
  if (error instanceof Error && ['NotAllowedError', 'SecurityError'].includes(error.name)) {
    return '无法访问图片剪贴板，请点击图形区域后重试，或使用“导出图片”保存 PNG。';
  }
  return `复制失败：${error instanceof Error ? error.message : String(error)}`;
}
