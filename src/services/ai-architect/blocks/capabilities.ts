import type { CapabilityRef } from '../types';
import { getCapabilityDef } from './capability-catalog';
import { getAiBlockSpec, registerAiBlock, type AiBlockSpec } from './custom-block-engine';
 
export interface CapabilityBlockResult {
    slug: string;
    spec: AiBlockSpec;
    created: boolean;
}
 
// Materialise a requested capability as a registered, persisted Blockly block.
// If the block already exists (this session or persisted from a prior one) it is
// reused rather than duplicated. Returns null only for unknown capabilities or
// when registration genuinely fails (e.g. Blockly unavailable).
export function createCapabilityBlock(
    slug: string,
    params: Record<string, number | string>
): CapabilityBlockResult | null {
    const def = getCapabilityDef(slug);
    if (!def) return null;
    const type = `ai_${slug}`;
    const existing = getAiBlockSpec(type);
    if (existing) {
        // A spec (built-in or persisted) can exist while the Blockly block is
        // not registered yet — e.g. an import happens before the toolbox
        // mounted. Register it so the saved XML deserializes.
        if ((window as any).Blockly?.Blocks?.[type]) return { slug, spec: existing, created: false };
        return registerAiBlock(existing) ? { slug, spec: existing, created: true } : null;
    }
    const spec = def.buildSpec(params);
    const ok = registerAiBlock(spec, { persist: true });
    return ok ? { slug, spec, created: true } : null;
}
 
export function ensureCapabilityBlocks(capabilities: CapabilityRef[]): CapabilityBlockResult[] {
    const results: CapabilityBlockResult[] = [];
    const seen = new Set<string>();
    for (const cap of capabilities) {
        if (seen.has(cap.slug)) continue;
        seen.add(cap.slug);
        const res = createCapabilityBlock(cap.slug, cap.params);
        if (res) results.push(res);
    }
    return results;
}