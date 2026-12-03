import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import { validDraftShape, validateDefinition } from "../shared/temporal-definition.js";
import { projectPlan } from "../lib/temporal/prepare-bridge.js";
import { buildResumePlan, sanitizeSeed } from "../lib/temporal/resume-plan.js";
import { pipelineArtifacts } from "../lib/temporal/artifacts.js";
import { createVerifyRunner } from "../lib/verify-runner.js";
import { VERIFY_LIMITS } from "../lib/verify.js";
import { collectRunDiff, createVerifyStepRunner, readVerifyDetails } from "../lib/temporal/verify-step.js";
import { modelBridge } from "../lib/temporal/model-bridge.js";
import { temporalRoutes } from "../routes/temporal.js";
import { DefinitionStore, slugOf } from "../lib/temporal/definitions.js";
import { workspaceOf } from "../lib/temporal/workspace.js";

function baseDefinition(verifyOverrides = {}) {
  return {
    name: "Feature pipeline",
    directory: "/tmp/proj",
    inputs: [{ name: "task", type: "string", required: true }],
    steps: [
      {
        id: "impl",
        name: "Implement",
        type: "model",
        dependsOn: [],
        engine: "claude",
        model: "claude-sonnet-4-5",
        instruction: "Do {{input.task}}",
        timeoutSeconds: 300,
        maxAttempts: 2,
      },
      {
        id: "tests",
        name: "Run tests",
        type: "command",
        dependsOn: ["impl"],
        command: "run-tests",
        timeoutSeconds: 120,
        maxAttempts: 1,
      },
      {
        id: "gate",
        name: "Adversarial verify",
        type: "verify",
        dependsOn: ["tests"],
        engine: "codex",
        model: "gpt-5.3-codex",
        targetStep: "impl",
        testStep: "tests",
        openspecChange: "my-change",
        criteria: "Check {{input.task}} and {{steps.impl}}",
        onFail: "approve",
        maxReworks: 2,
        timeoutSeconds: 180,
        maxAttempts: 2,
        ...verifyOverrides,
      },
    ],
  };
}

test("temporal-definition: validates cross-family verify step and rejects invalid configs", () => {
  const ok = baseDefinition();
  assert.equal(validDraftShape(ok), true);
  assert.deepEqual(validateDefinition(ok), { valid: true, errors: [] });

  // Same family rejected without allowSameFamily
  const sameFam = baseDefinition({ engine: "claude", model: "claude-opus-4-5" });
  const rSame = validateDefinition(sameFam);
  assert.equal(rSame.valid, false);
  assert.ok(rSame.errors.some((e) => e.field === "gate" && e.message.includes("семейств")));

  // Same family accepted with explicit allowSameFamily: true
  const sameFamOk = baseDefinition({ engine: "claude", model: "claude-opus-4-5", allowSameFamily: true });
  assert.equal(validateDefinition(sameFamOk).valid, true);

  // targetStep must be an ancestor model step
  const badTarget = baseDefinition({ targetStep: "tests" });
  assert.equal(validateDefinition(badTarget).valid, false);

  // testStep must be an ancestor command step
  const badTest = baseDefinition({ testStep: "impl" });
  assert.equal(validateDefinition(badTest).valid, false);

  // openspecChange path traversal rejected
  const badSpec = baseDefinition({ openspecChange: "../etc/passwd" });
  assert.equal(validateDefinition(badSpec).valid, false);

  // Invalid onFail & template ref rejected
  const badPolicy = baseDefinition({ onFail: "explode", criteria: "Use {{input.missing}}" });
  const rPolicy = validateDefinition(badPolicy);
  assert.equal(rPolicy.valid, false);
  assert.ok(rPolicy.errors.some((e) => e.message.includes("block, approve или report")));
  assert.ok(rPolicy.errors.some((e) => e.message.includes("missing")));
});

test("prepare-bridge & resume-plan: projects safe verify fields and preserves verifications seed", () => {
  const def = baseDefinition();
  const plan = projectPlan(def);
  const vStep = plan.steps.find((s) => s.id === "gate");
  assert.deepEqual(vStep, {
    id: "gate",
    type: "verify",
    dependsOn: ["tests"],
    timeoutSeconds: 180,
    maxAttempts: 2,
    onFail: "approve",
    reworkTarget: "impl",
    maxReworks: 2,
  });
  assert.equal("criteria" in vStep, false);
  assert.equal("model" in vStep, false);

  const resume = buildResumePlan({
    sourceDefinition: def,
    targetDefinition: def,
    sourceState: {
      steps: { impl: "completed", tests: "completed", gate: "completed" },
      reworks: { gate: 1 },
      verifications: {
        gate: {
          verdict: "pass",
          summary: "All good",
          blockers: 0,
          warnings: 1,
          crossFamily: true,
          engine: "codex",
          model: "gpt-5.3-codex",
        },
      },
    },
    fromStepId: "gate",
  });
  assert.deepEqual(resume.reusedSteps, ["impl", "tests"]);

  const fullSeed = sanitizeSeed(
    {
      steps: { impl: "completed", tests: "completed", gate: "completed" },
      reworks: { gate: 1 },
      verifications: {
        gate: { verdict: "fail", blockers: 2, crossFamily: true, secret: "must-be-dropped" },
      },
    },
    def.steps,
  );
  assert.equal(fullSeed.reworks.gate, 1);
  assert.deepEqual(fullSeed.verifications.gate, { verdict: "fail", blockers: 2, crossFamily: true });
});

test("verify-step + modelBridge + routes/temporal: executes verify, writes artifacts & auto-populates rework note", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "th-tverify-"));
  try {
    const projectDir = path.join(tmp, "proj");
    mkdirSync(path.join(projectDir, "openspec", "changes", "auto-change", "specs", "core"), { recursive: true });
    writeFileSync(path.join(projectDir, "openspec", "changes", "auto-change", "proposal.md"), "# Auto change\n", "utf8");
    writeFileSync(path.join(projectDir, "openspec", "changes", "auto-change", "tasks.md"), "- [ ] Implement gate\n", "utf8");
    writeFileSync(
      path.join(projectDir, "openspec", "changes", "auto-change", "specs", "core", "spec.md"),
      "#### Scenario: Must pass\n- **THEN** verdict is pass\n",
      "utf8",
    );

    const db = new DatabaseSync(":memory:");
    const artifactDir = path.join(tmp, "artifacts");
    const results = pipelineArtifacts(db, artifactDir);
    const store = new DefinitionStore({ file: path.join(tmp, "defs.json") });
    const user = { id: "admin", role: "admin" };

    const def = baseDefinition({ openspecChange: null });
    def.directory = projectDir;
    const rec = store.create(user.id, def);
    const pub = store.publish(user.id, rec.id, rec.revision);

    const wfId = "11111111-2222-3333-4444-555555555555";
    // Save prior author + test outputs
    mkdirSync(artifactDir, { recursive: true });
    writeFileSync(path.join(artifactDir, "rec-impl"), "Author implemented the gate", "utf8");
    writeFileSync(path.join(artifactDir, "rec-tests"), "PASS 12/12 tests", "utf8");
    results.remember(wfId, "impl", "rec-impl");
    results.remember(wfId, "tests", "rec-tests");

    const prompts = [];
    let callCount = 0;
    const verifier = createVerifyRunner({
      engineAllowed: () => true,
      availableModels: () => ({ claude: ["claude-sonnet-4-5"], codex: ["gpt-5.3-codex"] }),
      customRun: async ({ prompt }) => {
        prompts.push(prompt);
        callCount += 1;
        if (callCount === 1) {
          return JSON.stringify({
            verdict: "fail",
            summary: "Missing null check",
            criteria: [{ text: "Implement gate", status: "disputed", evidence: "Null input crashes" }],
            findings: [
              {
                severity: "blocker",
                file: "src/gate.js",
                line: 12,
                title: "Unhandled null",
                detail: "Guard against null input",
                suggestion: "Add if (!x) return null",
              },
            ],
          });
        }
        return JSON.stringify({
          verdict: "pass",
          summary: "Fixed and verified",
          criteria: [{ text: "Implement gate", status: "proven", evidence: "Guard added" }],
          findings: [],
        });
      },
    });

    const verifyStep = createVerifyStepRunner({
      db,
      verifier,
      results,
      artifactDirectory: artifactDir,
      dirAllowed: () => true,
      engineAllowed: () => true,
      collectDiff: async () => ({ diff: "diff --git a/src/gate.js b/src/gate.js\n+const x = 1;\n", files: ["src/gate.js"], truncated: false }),
    });

    const outcomes = [];
    const invoke = modelBridge({
      lookupStart: async () => ({
        workflowId: wfId,
        owner: user.id,
        definitionId: rec.id,
        version: pub.versions[0].version,
        inputs: JSON.stringify({ task: "Ship verify gate" }),
      }),
      getUser: async () => user,
      store,
      dirAllowed: () => true,
      engineAllowed: () => true,
      adapters: {},
      results,
      verifyStep,
      stepOutcome: async (ev) => outcomes.push(ev),
    });

    // 1st run -> issues_found
    const res1 = await invoke("step", { workflowId: wfId, stepId: "gate" });
    assert.equal(res1.state, "done");
    assert.equal(res1.verdict, "fail");
    assert.equal(res1.blockers, 1);
    assert.equal(res1.crossFamily, true);
    assert.equal(res1.openspecChange, "auto-change");
    assert.equal(outcomes.length, 1);
    assert.equal(outcomes[0].error, null);

    // Prompt included diff, test output, auto-detected OpenSpec change, and rendered criteria
    assert.ok(prompts[0].includes("PASS 12/12 tests"));
    assert.ok(prompts[0].includes("Implement gate"));
    assert.ok(prompts[0].includes("Ship verify gate"));
    assert.ok(prompts[0].includes("Author implemented the gate"));

    // Markdown report saved in results & JSON saved in run folder
    const md1 = await results.read(wfId, "gate");
    assert.ok(md1.includes("Missing null check"));
    assert.ok(md1.includes("Unhandled null"));

    const folder = results.runFolder(wfId);
    const workspace = workspaceOf(projectDir, slugOf(rec));
    const details = await readVerifyDetails(workspace, folder, ["gate"]);
    assert.equal(details.gate.verdict, "fail");
    assert.equal(details.gate.findings.length, 1);

    // Routes test: GET /runs/:id returns verifyDetails & POST /actions rework auto-writes rework-impl.md
    let sent = null;
    const applied = [];
    const routes = temporalRoutes({
      sendJson: (_res, status, data) => { sent = { status, data }; },
      readJsonBody: async (req) => req._body,
      dirAllowed: () => true,
      engineAllowed: () => true,
      store,
      results,
      verifyAvailable: true,
      lookupRun: async () => ({
        workflowId: wfId,
        owner: user.id,
        definitionId: rec.id,
        version: pub.versions[0].version,
        inputs: JSON.stringify({ task: "Ship verify gate" }),
      }),
      describeRun: async () => ({
        workflowId: wfId,
        runId: "run-1",
        status: "RUNNING",
        state: {
          steps: { impl: "completed", tests: "completed", gate: "running" },
          pending: ["gate"],
          verifications: { gate: res1 },
          reworks: {},
        },
      }),
      applyAction: async (_uid, _wf, cmd) => {
        if (cmd.action === "rework") {
          const reworkFile = path.join(workspace, "runs", folder, "rework-impl.md");
          const preWritten = readFileSync(reworkFile, "utf8");
          assert.ok(preWritten.includes("Unhandled null"), "BUG-341: rework-impl.md must exist BEFORE applyAction wakes Temporal");
          if (cmd.note === "FORCE_REJECT") {
            throw Object.assign(new Error("rejected"), { status: 409 });
          }
        }
        applied.push(cmd);
        return { ok: true };
      },
    });

    const getRunRoute = routes.find((r) => r.method === "GET" && r.path instanceof RegExp && r.path.test(`/teleharness/api/temporal/runs/${wfId}`));
    await getRunRoute.handler({ user, res: {}, match: [null, wfId] });
    assert.equal(sent.status, 200);
    assert.equal(sent.data.verifyDetails.gate.verdict, "fail");
    assert.equal(sent.data.steps.find((s) => s.id === "gate").reworkTarget, "impl");

    const actionRoute = routes.find((r) => r.method === "POST" && r.path instanceof RegExp && r.path.test(`/teleharness/api/temporal/runs/${wfId}/actions`));
    // Rejected rework rolls back rework-impl.md
    await assert.rejects(
      actionRoute.handler({
        user,
        res: {},
        req: { _body: { action: "rework", stepId: "gate", generation: "run-1", note: "FORCE_REJECT" } },
        match: [null, wfId],
      }),
      (err) => err?.status === 409,
    );
    assert.equal(existsSync(path.join(workspace, "runs", folder, "rework-impl.md")), false, "BUG-341: rejected rework must roll back rework-impl.md");

    await actionRoute.handler({
      user,
      res: {},
      req: { _body: { action: "rework", stepId: "gate", generation: "run-1", note: "Also add unit test" } },
      match: [null, wfId],
    });
    assert.equal(sent.status, 200);
    assert.equal(applied.length, 1);
    const reworkMd = readFileSync(path.join(workspace, "runs", folder, "rework-impl.md"), "utf8");
    assert.ok(reworkMd.includes("Unhandled null"));
    assert.ok(reworkMd.includes("Also add unit test"));

    // 2nd run after rework overwrites artifact receipt cleanly (no Receipt conflict!)
    const res2 = await invoke("step", { workflowId: wfId, stepId: "gate" });
    assert.equal(res2.state, "done");
    assert.equal(res2.verdict, "pass");
    const md2 = await results.read(wfId, "gate");
    assert.ok(md2.includes("Fixed and verified"));
    const vr = db.prepare("SELECT state, receipt FROM verify_runs WHERE workflow_id=? AND step=?").get(wfId, "gate");
    const mr = db.prepare("SELECT receipt FROM model_results WHERE workflow_id=? AND step=?").get(wfId, "gate");
    assert.equal(vr?.state, "done");
    assert.equal(vr?.receipt, mr?.receipt);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("verify-step: maps provider rate limit to quota_wait and blocks forbidden engine", async () => {
  const def = baseDefinition();
  const user = { id: "tenant1", role: "user" };
  const limitVerifier = createVerifyRunner({
    engineAllowed: () => true,
    availableModels: () => ({ codex: ["gpt-5.3-codex"] }),
    customRun: async () => {
      throw new Error("429 rate limit exceeded");
    },
  });
  const stepRunner = createVerifyStepRunner({
    verifier: limitVerifier,
    dirAllowed: () => true,
    engineAllowed: () => true,
    collectDiff: async () => ({ diff: "", files: [], truncated: false }),
  });
  const rLimit = await stepRunner.runStep({
    user,
    workflowId: "wf-1",
    stepId: "gate",
    definition: def,
    step: def.steps[2],
  });
  assert.equal(rLimit.state, "quota_wait");

  // Forbidden engine (claude for tenant without access)
  const forbiddenRunner = createVerifyStepRunner({
    verifier: limitVerifier,
    dirAllowed: () => true,
    engineAllowed: () => false,
    collectDiff: async () => ({ diff: "", files: [], truncated: false }),
  });
  const rForbidden = await forbiddenRunner.runStep({
    user,
    workflowId: "wf-1",
    stepId: "gate",
    definition: def,
    step: { ...def.steps[2], engine: "claude", allowSameFamily: true },
  });
  assert.equal(rForbidden.state, "failed");
  assert.equal(rForbidden.nonRetryable, true);
});

test("BUG-469: collectRunDiff includes untracked files (respecting .gitignore) and truncates >2MB diffs cleanly without maxBuffer failure", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "verify-diff-469-"));
  const git = (...args) => execFileSync("git", args, {
    cwd: dir,
    env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "t@e.local", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "t@e.local" },
    encoding: "utf8",
  });
  try {
    git("init", "-b", "main");
    writeFileSync(path.join(dir, ".gitignore"), "ignored.log\n", "utf8");
    writeFileSync(path.join(dir, "tracked.txt"), "hello\n", "utf8");
    git("add", ".gitignore", "tracked.txt");
    git("commit", "-m", "initial");

    // 1. Untracked non-ignored file + ignored file (with base=null and base="main")
    writeFileSync(path.join(dir, "brand-new.js"), "export const answer = 42;\n", "utf8");
    writeFileSync(path.join(dir, "ignored.log"), "secret\n", "utf8");

    const rHead = await collectRunDiff({ dir, base: null, untrusted: true });
    assert.ok(rHead.files.includes("brand-new.js"), "untracked file must appear in files");
    assert.equal(rHead.files.includes("ignored.log"), false, "gitignored file must be excluded");
    assert.ok(rHead.diff.includes("diff --git a/brand-new.js b/brand-new.js"), "untracked file header in diff");
    assert.ok(rHead.diff.includes("+export const answer = 42;"), "untracked file contents in diff");
    assert.equal(rHead.truncated, false);

    const rBase = await collectRunDiff({ dir, base: "main", untrusted: true });
    assert.ok(rBase.files.includes("brand-new.js"), "untracked file must appear with base branch too");
    assert.ok(rBase.diff.includes("+export const answer = 42;"));

    // 2. Tracked diff > 2.2 MiB (exceeds default execFile 2 MiB maxBuffer) -> must NOT return empty diff!
    const hugeLine = "x".repeat(1000) + "\n";
    writeFileSync(path.join(dir, "tracked.txt"), hugeLine.repeat(2300), "utf8"); // ~2.3 MB

    const rHuge = await collectRunDiff({ dir, base: "main", untrusted: true });
    assert.equal(rHuge.truncated, true, "diff > diffMax must set truncated=true");
    assert.equal(rHuge.diff.length, VERIFY_LIMITS.diffMax, "diff must be cleanly capped at diffMax");
    assert.ok(rHuge.files.includes("tracked.txt"), "files list must still include tracked.txt");
    assert.ok(rHuge.files.includes("brand-new.js"), "files list must still include brand-new.js");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
