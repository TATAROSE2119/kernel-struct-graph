import { readFileSync } from 'node:fs';

export const runtimePlatforms = JSON.parse(readFileSync(new URL('./runtime-platforms.json', import.meta.url), 'utf8'));
export function resolveTarget(value = process.env.KSG_TARGET || `${process.platform}-${process.arch}`) {
  if (!Object.hasOwn(runtimePlatforms.targets, value)) {
    throw new Error(`Unsupported extension target: ${value}. Choose ${Object.keys(runtimePlatforms.targets).join(', ')}.`);
  }
  return value;
}
