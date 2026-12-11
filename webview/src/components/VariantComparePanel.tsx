import { useState } from 'react';
import { computeFieldDiff, formatHexOffset, type FieldDiffEntry } from '../../../shared/layoutDiff';
import { formatBits } from '../../../shared/layout';
import type { StructInfo, StructLayoutVariant } from '../../../shared/types';

export const tuBasename = (file: string) => file.split(/[/\\]/).pop() || file;

export function variantLabel(variant: StructLayoutVariant, index: number): string {
  const id = index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
  const size = variant.sizeBytes === undefined ? 'Unknown size' : `${variant.sizeBytes}B`;
  const tu = variant.occurrences[0]?.tuPath;
  return `Variant ${id}: ${size}${tu ? ` (${tuBasename(tu)})` : ''}`;
}

const symbols = { added: '+', removed: '−', changed: '~', unchanged: '=' };
function FieldDifference({ entry }: { entry: FieldDiffEntry }) {
  const { base, compare, changes, kind } = entry;
  const field = compare ?? base!;
  const descriptions = changes.map((change) => {
    if (change === 'offset') return `offset: ${formatHexOffset(base?.offsetBits)} → ${formatHexOffset(compare?.offsetBits)}`;
    if (change === 'size') return `size: ${formatBits(base?.sizeBits)} → ${formatBits(compare?.sizeBits)}`;
    return `type: ${base?.canonicalType || base?.type} → ${compare?.canonicalType || compare?.type}`;
  });
  return <li className={`field-diff-${kind}`}>
    <span className="field-diff-symbol" aria-label={kind}>{symbols[kind]}</span>
    <code>{field.name}</code>
    <span>{descriptions.length ? descriptions.join(' · ') : `${field.type} at ${formatHexOffset(field.offsetBits)}`}</span>
  </li>;
}

export function VariantComparePanel({ id, struct, busy, onSelect }: {
  id: string; struct: StructInfo; busy: boolean; onSelect: (layoutDigest: string) => void;
}) {
  const [compareDigest, setCompareDigest] = useState<string>();
  const [showUnchanged, setShowUnchanged] = useState(false);
  const variants = struct.layoutVariants ?? [];
  const comparison = variants.find((variant) => variant.layoutDigest === compareDigest && compareDigest !== struct.layoutDigest);
  const diff = comparison && computeFieldDiff(struct.fields, comparison.fields);
  return <section id={id} className="variant-compare nodrag nopan nowheel" aria-label={`Layout variants for ${struct.name}`}>
    <ul className="variant-options">{variants.map((variant, index) => {
      const active = variant.layoutDigest === struct.layoutDigest;
      const label = variantLabel(variant, index);
      return <li key={variant.layoutDigest}>
        <span title={variant.occurrences.map((occurrence) => occurrence.tuPath).join('\n')}>{label}</span>
        {active ? <span className="active-variant">Current</span> : <>
          <button aria-label={`Switch to ${label}`} disabled={busy} onClick={() => onSelect(variant.layoutDigest)}>Switch</button>
          <button aria-label={`Diff with ${label}`} aria-pressed={comparison === variant} onClick={() =>
            setCompareDigest(comparison === variant ? undefined : variant.layoutDigest)}>Diff</button>
        </>}
      </li>;
    })}</ul>
    {diff && <div className="variant-diff" aria-label="Layout differences">
      {struct.sizeBits !== comparison.sizeBits && <p>Size <code>{formatBits(struct.sizeBits)} → {formatBits(comparison.sizeBits)}</code></p>}
      {struct.alignBits !== comparison.alignBits && <p>Alignment <code>{formatBits(struct.alignBits)} → {formatBits(comparison.alignBits)}</code></p>}
      <div className="variant-diff-toolbar">
        <span>{diff.counts.added} added · {diff.counts.removed} removed · {diff.counts.changed} changed</span>
        <label><input type="checkbox" checked={showUnchanged} onChange={(event) => setShowUnchanged(event.target.checked)} /> Show unchanged</label>
      </div>
      {diff.counts.added + diff.counts.removed + diff.counts.changed === 0 && <p>No top-level field changes.</p>}
      <ul className="field-diff-list">{diff.entries.filter((entry) => showUnchanged || entry.kind !== 'unchanged').map((entry, index) =>
        <FieldDifference key={index} entry={entry} />)}</ul>
    </div>}
  </section>;
}
