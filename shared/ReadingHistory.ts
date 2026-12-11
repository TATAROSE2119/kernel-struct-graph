import type { ReadingDocument, ReadingHistoryEntry, StructDataset } from './types';

export const HISTORY_LIMIT = 20;

/** Retain immutable datasets in the extension host, not in webview UI state. */
export class ReadingHistory {
  private entries: { info: ReadingHistoryEntry; dataset: StructDataset }[] = [];
  private index = -1;
  private revision = 0;

  constructor(private readonly sessionId: string, private readonly createId: () => string, private readonly limit = HISTORY_LIMIT) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error('History limit must be a positive integer.');
  }

  open(dataset: StructDataset): ReadingDocument {
    const root = dataset.structs.find((struct) => struct.id === dataset.rootId);
    if (!root) throw new Error('History requires a valid root type.');
    const sourceFile = dataset.sourceFile ?? root.source?.file;
    const info: ReadingHistoryEntry = {
      id: this.createId(), rootId: root.id, name: root.name, recordKind: root.recordKind ?? 'struct',
      sourceFile, sourceLine: root.source?.file === sourceFile ? root.source?.line : undefined,
      architecture: dataset.architecture,
      mode: dataset.dataSource === 'mock' ? 'mock' : dataset.compilation?.mode ?? 'manual',
      translationUnit: dataset.compilation?.translationUnit, output: dataset.compilation?.output,
      configFingerprint: dataset.compilation?.configHeaders?.map((header) => header.sha256.slice(0, 12)).join(', ') || undefined,
    };
    this.entries = [...this.entries.slice(0, this.index + 1), { info, dataset }].slice(-this.limit);
    this.index = this.entries.length - 1;
    this.revision++;
    return this.current()!;
  }

  openRoot(structId: string): ReadingDocument | undefined {
    const dataset = this.entries[this.index]?.dataset;
    if (!dataset || structId === dataset.rootId || !dataset.structs.some((struct) => struct.id === structId && !struct.incomplete)) return;
    return this.open({ ...dataset, rootId: structId, initialRelations: [] });
  }

  navigate(direction: 'back' | 'forward'): ReadingDocument | undefined {
    return this.move(this.index + (direction === 'back' ? -1 : 1));
  }

  goTo(entryId: string): ReadingDocument | undefined {
    return this.move(this.entries.findIndex((entry) => entry.info.id === entryId));
  }

  patchCurrentDataset(updater: (dataset: StructDataset) => StructDataset): ReadingDocument | undefined {
    const entry = this.entries[this.index];
    if (!entry) return;
    const dataset = updater(entry.dataset);
    if (dataset !== entry.dataset) {
      entry.dataset = dataset;
      this.revision++;
    }
    return this.current();
  }

  private move(index: number): ReadingDocument | undefined {
    if (index === this.index || index < 0 || index >= this.entries.length) return;
    this.index = index;
    this.revision++;
    return this.current();
  }

  current(): ReadingDocument | undefined {
    const entry = this.entries[this.index];
    if (!entry) return;
    return { dataset: entry.dataset, history: {
      sessionId: this.sessionId, revision: this.revision, entries: this.entries.map((item) => item.info),
      index: this.index, currentId: entry.info.id,
    } };
  }
}
