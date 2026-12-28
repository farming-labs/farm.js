import { statSync } from "node:fs";
import path from "path";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { farmTestDefaults } from "../../vitest.shared";

/**
 * Splits the test files of `--shard` by size. Vitest gives each shard the same number of files,
 * which would make one of three shards a third longer than the others. Size follows duration
 * closely enough here, and every shard reads the same sizes from the same checkout.
 */
class SizeBalancedSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const shards = Array.from({ length: count }, () => ({ size: 0, files: [] as typeof files }));
    const sized = files.map((file) => ({ file, size: statSync(file.moduleId).size }));
    sized.sort((a, b) => b.size - a.size || (a.file.moduleId < b.file.moduleId ? -1 : 1));
    for (const { file, size } of sized) {
      const smallest = shards.reduce((least, shard) => (shard.size < least.size ? shard : least));
      smallest.size += size;
      smallest.files.push(file);
    }
    return shards[index - 1].files;
  }
}

export default defineConfig({
  root: path.resolve(__dirname),
  css: {
    postcss: {
      plugins: [],
    },
  },
  test: {
    ...farmTestDefaults,
    environment: "jsdom",
    globals: true,
    sequence: { sequencer: SizeBalancedSequencer },
    include: ["src/**/*.test.{ts,tsx}", "src/**/*.spec.{ts,tsx}"],
    coverage: {
      include: ["src/**/*.{ts,tsx}"],
      reporter: ["text", "json", "html"],
      exclude: ["node_modules/", "dist/", "**/*.test.*", "**/*.spec.*"],
    },
  },
});
