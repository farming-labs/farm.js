/**
 * Nitro groups node_modules into `_libs` chunks with a function `name`, and
 * Rolldown warns (MISSING_CODE_SPLITTING_GROUP_DEBUG_NAME) on every build when
 * such a group has no `debugName`. Name the groups so app builds stay quiet.
 */
export function nameCodeSplittingGroups(bundlerConfig: unknown): void {
  const outputs = (bundlerConfig as { output?: unknown } | null)?.output;
  for (const output of Array.isArray(outputs) ? outputs : [outputs]) {
    const groups = (output as { codeSplitting?: { groups?: unknown } } | undefined)?.codeSplitting
      ?.groups;
    if (!Array.isArray(groups)) continue;
    groups.forEach((group: { name?: unknown; debugName?: string } | null, index) => {
      if (group && typeof group.name === "function" && !group.debugName) {
        group.debugName = index === 0 ? "libs" : `libs-${index}`;
      }
    });
  }
}
