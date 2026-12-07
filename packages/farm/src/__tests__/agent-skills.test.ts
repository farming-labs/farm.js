import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildFarmAgentSkillsIndex,
  computeFarmSha256Digest,
  computeFarmSha256DigestSync,
  createFarmAgentSkillsResponse,
  FARM_AGENT_SKILLS_INDEX_PATH,
  FARM_AGENT_SKILLS_SCHEMA,
  parseFarmSkillMarkdown,
  parseFarmSkillResourceUri,
  toFarmSkillResourceUri,
  validateFarmSha256Digest,
  validateFarmSkillFilePath,
  validateFarmSkillName,
  verifyFarmSha256Digest,
  type FarmStaticSkill,
} from "../agent-skills";
import { loadFarmPublicAgentSkills, loadFarmPublicAgentSkillsSync } from "../agent-skills-fs";

const tmpDirs: string[] = [];

afterEach(async () => {
  while (tmpDirs.length > 0) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("agent-skills primitives", () => {
  it("computes and verifies SHA-256 digests and validates names/paths", async () => {
    const content = "# Hello Skill\nUse carefully.\n";
    const digest = await computeFarmSha256Digest(content);
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(computeFarmSha256DigestSync(content)).toBe(digest);
    for (const sample of [
      "",
      "a",
      "x".repeat(55),
      "x".repeat(56),
      "x".repeat(63),
      "x".repeat(64),
      "x".repeat(128),
      "日本語🚀Farm.js",
    ]) {
      expect(computeFarmSha256DigestSync(sample)).toBe(await computeFarmSha256Digest(sample));
    }
    expect(validateFarmSha256Digest(digest)).toBe(digest);
    expect(await verifyFarmSha256Digest(content, digest)).toBe(true);
    expect(await verifyFarmSha256Digest(`${content}tampered`, digest)).toBe(false);

    expect(validateFarmSkillName("deploy-app_1")).toBe("deploy-app_1");
    expect(() => validateFarmSkillName("../escape")).toThrow();
    expect(() => validateFarmSkillName("UpperCase")).toThrow();

    expect(validateFarmSkillFilePath("scripts/check.sh")).toBe("scripts/check.sh");
    expect(() => validateFarmSkillFilePath("../secret.txt")).toThrow();
    expect(() => validateFarmSkillFilePath("/etc/passwd")).toThrow();
    expect(() => validateFarmSkillFilePath("a\\b")).toThrow();
  });

  it("round-trips skill:// URIs and parses SKILL.md frontmatter", () => {
    const uri = toFarmSkillResourceUri("farm-cli", "references/api guide.md");
    expect(uri).toBe("skill://farm-cli/references/api%20guide.md");
    expect(parseFarmSkillResourceUri(uri)).toEqual({
      name: "farm-cli",
      path: "references/api guide.md",
    });
    expect(parseFarmSkillResourceUri("skill://farm-cli/../escape")).toBeNull();
    expect(parseFarmSkillResourceUri("https://example.com/SKILL.md")).toBeNull();

    const parsed = parseFarmSkillMarkdown(
      "---\nname: farm-cli\ntitle: \"Farm CLI\"\ndescription: 'Run Farm commands'\n---\n# Body\n",
    );
    expect(parsed).toEqual({
      name: "farm-cli",
      title: "Farm CLI",
      description: "Run Farm commands",
      body: "# Body\n",
    });
  });

  it("builds and serves /.well-known/agent-skills/index.json and skill files with ETags", async () => {
    const body = "# Release\nRun tests first.\n";
    const digest = await computeFarmSha256Digest(body);
    const script = "#!/bin/sh\necho ok\n";
    const scriptDigest = await computeFarmSha256Digest(script);
    const skills: FarmStaticSkill[] = [
      {
        name: "release",
        description: "Release checklist",
        content: body,
        digest,
        files: [{ path: "scripts/verify.sh", content: script, digest: scriptDigest }],
      },
    ];

    const index = buildFarmAgentSkillsIndex(skills, "https://acme.test", "/app");
    expect(index).toEqual({
      $schema: FARM_AGENT_SKILLS_SCHEMA,
      skills: [
        {
          name: "release",
          type: "skill-md",
          description: "Release checklist",
          url: "https://acme.test/app/.well-known/agent-skills/release/SKILL.md",
          digest,
        },
      ],
    });

    const indexRes = createFarmAgentSkillsResponse(
      new Request(`https://acme.test${FARM_AGENT_SKILLS_INDEX_PATH}`),
      skills,
    )!;
    expect(indexRes.status).toBe(200);
    expect(await indexRes.json()).toMatchObject({
      $schema: FARM_AGENT_SKILLS_SCHEMA,
      skills: [{ name: "release", digest }],
    });

    const skillRes = createFarmAgentSkillsResponse(
      new Request("https://acme.test/.well-known/agent-skills/release/SKILL.md"),
      skills,
    )!;
    expect(skillRes.status).toBe(200);
    expect(skillRes.headers.get("x-skill-digest")).toBe(digest);
    expect(await skillRes.text()).toBe(body);

    const notModified = createFarmAgentSkillsResponse(
      new Request("https://acme.test/.well-known/agent-skills/release/SKILL.md", {
        headers: { "If-None-Match": skillRes.headers.get("etag")! },
      }),
      skills,
    )!;
    expect(notModified.status).toBe(304);

    const fileRes = createFarmAgentSkillsResponse(
      new Request("https://acme.test/.well-known/agent-skills/release/scripts/verify.sh"),
      skills,
    )!;
    expect(fileRes.status).toBe(200);
    expect(fileRes.headers.get("x-skill-digest")).toBe(scriptDigest);
    expect(await fileRes.text()).toBe(script);
  });

  it("loads public/.well-known/agent-skills both async and sync with matching SHA-256 digests", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-skills-"));
    tmpDirs.push(root);
    const skillDir = path.join(root, "public", ".well-known", "agent-skills", "ops-runbook");
    await fs.mkdir(path.join(skillDir, "checks"), { recursive: true });
    await fs.writeFile(
      path.join(skillDir, "SKILL.md"),
      "---\nname: ops-runbook\ndescription: Production runbook\n---\n# Ops\n",
    );
    await fs.writeFile(path.join(skillDir, "checks", "health.json"), '{"ok":true}\n');

    const asyncLoaded = await loadFarmPublicAgentSkills(root);
    const syncLoaded = loadFarmPublicAgentSkillsSync(root);

    expect(asyncLoaded).toHaveLength(1);
    expect(syncLoaded).toEqual(asyncLoaded);
    expect(asyncLoaded[0]!.name).toBe("ops-runbook");
    expect(asyncLoaded[0]!.description).toBe("Production runbook");
    expect(asyncLoaded[0]!.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(asyncLoaded[0]!.files).toEqual([
      expect.objectContaining({
        path: "checks/health.json",
        mimeType: "application/json",
        content: '{"ok":true}\n',
      }),
    ]);
  });
});
