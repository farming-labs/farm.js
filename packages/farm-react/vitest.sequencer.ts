import { BaseSequencer, type TestSpecification } from "vitest/node";

// On a cold runner Vitest orders by file size. The short entry files for the
// two map/reorder runtimes and the filter and slice suites take the longest.
export class KeyedArraySequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const sorted = await super.sort(files);
    if (!process.env.CI) return sorted;

    const slow = (file: TestSpecification) =>
      Number(/compiler-runtime-keyed-array-(map-reorder|filter|slice)-hints/.test(file.moduleId));
    return sorted.sort((a, b) => slow(b) - slow(a));
  }
}
