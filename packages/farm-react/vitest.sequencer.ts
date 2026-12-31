import { BaseSequencer, type TestSpecification } from "vitest/node";
import { selectShard, weight } from "../../vitest.shard";

// On a cold runner Vitest orders by file size. The short entry files for the
// two map/reorder runtimes and the filter and slice suites take the longest.
export class KeyedArraySequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!;
    return selectShard(files, index, count);
  }

  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const sorted = await super.sort(files);
    if (!process.env.CI) return sorted;
    if (this.ctx.config.shard) return sorted.sort((a, b) => weight(b) - weight(a));

    const slow = (file: TestSpecification) =>
      Number(/compiler-runtime-keyed-array-(map-reorder|filter|slice)-hints/.test(file.moduleId));
    return sorted.sort((a, b) => slow(b) - slow(a));
  }
}
