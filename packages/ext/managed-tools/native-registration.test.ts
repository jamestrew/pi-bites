import { writeFileSync, existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { getShellConfig } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { expect, test } from "vitest";
import { Type } from "typebox";
import { setup, textOf } from "./test/native-session.js";
import type { CommandAuthorizationRequest } from "../bash-gate/index.js";

const NORMAL = ["edit", "write", "codemode", "exec_command", "write_stdin", "view_image"];

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
test.each(["gpt-6.1-sol", "claude"])(
  "native only mode uses the same selected tools on %s",
  async (model) => {
    const h = await setup(undefined, { model });
    const result = await h.run(
      `text(ALL_TOOLS.map(t=>t.name)); text(await Promise.all([tools.exec_command({cmd:'printf hello',login:false}),tools.exec_command({cmd:'printf failed; exit 7',login:false})]));`,
    );
    expect(result.isError, textOf(result)).toBe(false);
    expect(textOf(result)).toContain('"output":"hello"');
    expect(textOf(result)).toContain('"exit_code":7');
    expect(h.session.getActiveToolNames().sort()).toEqual([...NORMAL].sort());
    expect(h.declarations.at(-1)).toEqual(["codemode"]);
    expect(textOf(result)).not.toContain("apply_patch");
    expect(
      h.events.filter((e) => e.type === "tool_execution_end" && e.toolName === "exec_command"),
    ).toHaveLength(2);
  },
);
test("edit and write remain native and images require explicit emission", async () => {
  const h = await setup();
  const edited = await h.run(
    `await tools.write({path:'file.txt',content:'before'});text(await tools.edit({path:'file.txt',oldText:'before',newText:'after'}));`,
  );
  expect(edited.isError, textOf(edited)).toBe(false);
  expect(readFileSync(join(h.cwd, "file.txt"), "utf8")).toBe("after");
  const data =
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGNkZGJmYGAAAAAqAAjaWO5EAAAAAElFTkSuQmCC";
  writeFileSync(join(h.cwd, "fixture.png"), Buffer.from(data, "base64"));
  const silent = await h.run(`store('picture',await tools.view_image({path:'fixture.png'}));`);
  expect(silent.isError, textOf(silent)).toBe(false);
  expect(silent.result.content.some((c: any) => c.type === "image")).toBe(false);
  const shown = await h.run(`image(load('picture'));`);
  expect(shown.result.content).toContainEqual({ type: "image", mimeType: "image/png", data });
});
test("model switches preserve selected tools, native store, and yielded processes", async () => {
  const h = await setup();
  await h.run(
    `store('shell',await tools.exec_command({cmd:'sleep .5; printf later; exit 3',login:false,yield_time_ms:250}));`,
  );
  await h.session.setModel(h.runtime.getModel("native-test", "claude")!);
  expect(h.session.getActiveToolNames().sort()).toEqual([...NORMAL].sort());
  const polled = await h.run(
    `text(await tools.write_stdin({session_id:load('shell').session_id}));`,
  );
  expect(textOf(polled)).toContain('"output":"later"');
  expect(textOf(polled)).toContain('"exit_code":3');
});
test("ineligible tools stay hidden; after reload on an ineligible model Pi requires reselection", async () => {
  const h = await setup(undefined, {
    defaultTools: ["codemode", "read", "view_image"],
  });
  const vision = h.runtime.getModel("native-test", "gpt-6.1-sol")!;
  const text = h.runtime.getModel("native-test", "text-only")!;
  await h.session.setModel(text);
  expect(textOf(await h.run("text(ALL_TOOLS.map(t => t.name));"))).not.toContain("view_image");
  await h.session.setModel(vision);
  expect(h.session.getCallableToolNames()).toContain("view_image");

  await h.session.setModel(text);
  await h.run("text(42)");
  await h.session.reload();
  await h.session.setModel(vision);
  expect(h.session.getActiveToolNames().sort()).toEqual(["codemode", "read"]);
  h.setTools(["codemode", "read", "view_image"]);
  expect(h.session.getCallableToolNames()).toContain("view_image");
});
test("shell-free sessions can read and load skills without discovering shell tools", async () => {
  const h = await setup(["read", "codemode", "tool_search"]);
  writeFileSync(join(h.cwd, "SKILL.md"), "fixture skill");
  const read = await h.run(
    `text(await tools.read({path:'SKILL.md'}));text(ALL_TOOLS.map(t=>t.name));text(await searchTools('shell'));`,
  );
  expect(read.isError, textOf(read)).toBe(false);
  expect(textOf(read)).toContain("fixture skill");
  for (const name of ["exec_command", "write_stdin", "bash", "apply_patch"]) {
    expect(h.session.getCallableToolNames()).not.toContain(name);
    expect(textOf(read)).not.toContain(name);
  }
  expect((await h.run(`await tools.exec_command({cmd:'touch forbidden'});`)).isError).toBe(true);
});
test("unselected shell tools stay unavailable to discovery and model changes", async () => {
  const h = await setup(undefined, {
    defaultTools: ["read", "codemode", "tool_search", "-exec_command", "-write_stdin"],
  });
  const discovery = await h.run(
    `text(ALL_TOOLS.map(t=>t.name));text(await searchTools('exec_command'));`,
  );
  expect(textOf(discovery)).not.toContain('"name":"exec_command"');
  const search = await h.call("tool_search", { query: "exec_command", limit: 1 });
  expect(search.result.details.loaded).not.toContain("exec_command");
  for (const model of ["claude", "gpt-6.1-sol"]) {
    await h.session.setModel(h.runtime.getModel("native-test", model)!);
    expect(h.session.getCallableToolNames()).not.toContain("exec_command");
  }
});
test("model-only collaboration remains direct and unreachable from scripts", async () => {
  const h = await setup(undefined, {
    extensionTools: [
      {
        name: "collaboration",
        label: "collaboration",
        description: "test",
        exposure: "model-only",
        parameters: Type.Object({}),
        async execute() {
          return { content: [{ type: "text", text: "direct" }], details: {} };
        },
      },
    ],
    defaultTools: ["codemode", "collaboration"],
  });
  const result = await h.run(`text(ALL_TOOLS.map(t=>t.name));`);
  expect(h.declarations.at(-1)).toEqual(expect.arrayContaining(["codemode", "collaboration"]));
  expect(h.session.getCallableToolNames()).not.toContain("collaboration");
  expect(textOf(result)).not.toContain("collaboration");
});
test("native Code Mode disable remains authoritative across model switches", async () => {
  const h = await setup(undefined, { defaultTools: ["read"] });
  for (const model of ["claude", "gpt-6.1-sol"]) {
    await h.session.setModel(h.runtime.getModel("native-test", model)!);
    expect(h.session.getActiveToolNames()).toEqual(["read"]);
  }
});

test("parallel shell reviews serialize dialogs, authorize once per launch, and pin launch cwd", async () => {
  const h = await setup(undefined, {
    gate: true,
    config: { bashGate: { rules: [{ cmd: "printf" }] } },
  });
  const first = Promise.withResolvers<string>();
  h.ui.select.mockImplementationOnce(() => first.promise);
  const pending = h.run(
    `text(await Promise.all([tools.exec_command({cmd:'printf one',login:false}),tools.exec_command({cmd:'printf two',login:false})]));`,
  );
  await expect.poll(() => h.ui.select.mock.calls.length).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(h.ui.select).toHaveBeenCalledTimes(1);
  first.resolve("Allow once");
  const result = await pending;
  expect(result.isError, textOf(result)).toBe(false);
  expect(textOf(result)).toContain('"output":"one"');
  expect(textOf(result)).toContain('"output":"two"');
  expect(h.ui.select).toHaveBeenCalledTimes(2);
});

test("reviews the absolute shell executable used for each launch", async () => {
  const requests: CommandAuthorizationRequest[] = [];
  const h = await setup(undefined, { onAuthorization: (request) => requests.push(request) });
  const workdir = join(h.cwd, "child");
  mkdirSync(workdir);
  const bash = getShellConfig().shell;
  symlinkSync(bash, join(workdir, "shell"));
  const result = await h.run(`
    for (const shell of ['bash', './shell']) {
      text(await tools.exec_command({cmd: 'printf "%s" "$PWD"', workdir: 'child', shell, login: false}));
    }
  `);
  expect(result.isError, textOf(result)).toBe(false);
  expect(textOf(result).match(/"exit_code":0/g)).toHaveLength(2);
  expect(textOf(result)).toContain(JSON.stringify(workdir));
  expect(requests[0]?.execution).toMatchObject({
    cwd: workdir,
    shell: expect.stringMatching(/^\/.*\/bash$/),
  });
  expect(requests[1]?.execution).toMatchObject({ cwd: workdir, shell: join(workdir, "shell") });
});

test("native scripts retain independent bounded evidence for approval and saved results", async () => {
  const requests: CommandAuthorizationRequest[] = [];
  const h = await setup(undefined, { onAuthorization: (request) => requests.push(request) });
  mkdirSync(join(h.cwd, "relative"));
  const result = await h.run(`
    await tools.exec_command({cmd: "printf 'REAL_HEAD '; printf '%20000s' x; printf ' REAL_TAIL'", workdir: "relative", login: false});
    await tools.exec_command({cmd: "printf done", login: false});
  `);
  expect(result.isError, textOf(result)).toBe(false);
  expect(requests).toHaveLength(2);
  const evidence = JSON.stringify(requests[1]!.nestedEvidence);
  expect(evidence).toContain("REAL_HEAD");
  expect(evidence).toContain("REAL_TAIL");
  expect(requests[1]!.nestedEvidence?.[0]).toMatchObject({
    cwd: join(h.cwd, "relative"),
    input: { workdir: join(h.cwd, "relative"), argv: ["-c"] },
  });
  expect(evidence).toContain("omitted_approx_tokens");
  expect(evidence.length).toBeLessThan(6000);
  expect(result.result.details.reviewEvidence).toHaveLength(2);
  const saved = h.session.messages.find(
    (message) => message.role === "toolResult" && message.toolName === "codemode",
  );
  expect(JSON.stringify(saved)).toContain("REAL_TAIL");
  await h.run(`await tools.exec_command({cmd: "printf next", login: false});`);
  expect(JSON.stringify(requests[2]!.nestedEvidence)).not.toContain("REAL_TAIL");
});

test("cancellation and throwing stale contexts reject late approval without launching", async () => {
  const h = await setup(undefined, {
    gate: true,
    config: { bashGate: { rules: [{ cmd: "touch" }] } },
  });
  const choice = Promise.withResolvers<string>();
  h.ui.select.mockImplementationOnce(() => choice.promise);
  const ctx = h.getContext();
  const pending = h.run(`await tools.exec_command({cmd:'touch forbidden',login:false});`);
  await expect.poll(() => h.ui.select.mock.calls.length).toBe(1);
  await h.session.abort();
  await pending;
  h.session.dispose();
  expect(() => ctx.cwd).toThrow();
  choice.resolve("Allow once");
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(existsSync(join(h.cwd, "forbidden"))).toBe(false);
});

test("a timed-out Code Mode script retires only its own yielded shell", async () => {
  const h = await setup();
  const unrelated = await h.run(`
    store('unrelated', await tools.exec_command({cmd: 'echo $$ > unrelated.pid; sleep 60', login: false, yield_time_ms: 250}));
  `);
  expect(unrelated.isError, textOf(unrelated)).toBe(false);
  const failed = await h.run(`// @options: {"timeout_ms": 1000}
    await tools.exec_command({cmd: 'echo $$ > timed-out.pid; sleep 60', login: false, yield_time_ms: 250});
    for (;;) {}
  `);
  expect(failed.isError).toBe(true);
  expect(textOf(failed)).toMatch(/timed out/i);
  const alive = (file: string) => {
    const pid = Number(readFileSync(join(h.cwd, file), "utf8").trim());
    expect(pid).toBeGreaterThan(1);
    return isAlive(pid);
  };
  await expect.poll(() => alive("timed-out.pid")).toBe(false);
  expect(alive("unrelated.pid")).toBe(true);
});

test("explicit cancellation kills only shells launched by the cancelled script", async () => {
  const h = await setup();
  await h.run(
    `store('unrelated',await tools.exec_command({cmd:'sleep 60',login:false,yield_time_ms:250}));`,
  );
  const pending = h.run(
    `store('cancelled',await tools.exec_command({cmd:'echo $$ > owned.pid; sleep 60',login:false,yield_time_ms:250})); await tools.exec_command({cmd:'sleep 60',login:false,yield_time_ms:30000});`,
  );
  await expect
    .poll(
      () =>
        h.events.filter((e) => e.type === "tool_execution_end" && e.toolName === "exec_command")
          .length,
    )
    .toBe(2);
  const pid = Number(readFileSync(join(h.cwd, "owned.pid"), "utf8").trim());
  expect(
    pid,
    JSON.stringify(h.events.filter((e) => e.type === "tool_execution_end")),
  ).toBeGreaterThan(1);
  await h.session.abort();
  await pending;
  await expect
    .poll(() => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    })
    .toBe(false);
  // Polling a pre-existing session is not ownership: cancellation above leaves it alive.
  const result = await h.run(
    `text(await tools.write_stdin({session_id:load('unrelated').session_id,chars:''}));`,
  );
  expect(result.isError, textOf(result)).toBe(false);
  expect(textOf(result)).toContain('"session_id"');
}, 15000);

test("unhandled script errors cancel pending approvals and retire owned launches", async () => {
  const h = await setup(undefined, {
    gate: true,
    config: { bashGate: { rules: [{ cmd: "touch" }] } },
  });
  const choice = Promise.withResolvers<string>();
  h.ui.select.mockResolvedValueOnce("Allow once").mockImplementationOnce(() => choice.promise);
  const pending = h.run(
    `const shell=await tools.exec_command({cmd:'echo $$ > owned.pid; sleep 60',login:false,yield_time_ms:250}); text(shell); await Promise.all([tools.exec_command({cmd:'touch forbidden',login:false}),tools.exec_command({cmd:'printf done',login:false}).then(()=>{throw new Error('stop script');})]);`,
  );
  await expect.poll(() => h.ui.select.mock.calls.length).toBe(2);
  const result = await pending;
  expect(result.isError).toBe(true);
  choice.resolve("Allow once");
  const pid = Number(readFileSync(join(h.cwd, "owned.pid"), "utf8").trim());
  expect(pid).toBeGreaterThan(1);
  await expect.poll(() => isAlive(pid)).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(existsSync(join(h.cwd, "forbidden"))).toBe(false);
});

test.each(["tree", "reload", "shutdown"] as const)(
  "native %s retires shell handles without resurrecting live resources",
  async (event) => {
    const h = await setup();
    await h.run("text('initial branch')");
    const previous = h.session.sessionManager.getLeafId()!;
    const launched = await h.run(
      `store('old',await tools.exec_command({cmd:'echo $$ > owned.pid; sleep 60',login:false,yield_time_ms:250}));text(load('old'));`,
    );
    expect(launched.isError).toBe(false);
    const pid = Number(readFileSync(join(h.cwd, "owned.pid"), "utf8").trim());
    expect(isAlive(pid)).toBe(true);
    if (event === "tree") await h.session.navigateTree(previous, { summarize: false });
    else if (event === "reload") await h.session.reload();
    else await h.close();
    await expect.poll(() => isAlive(pid)).toBe(false);
    if (event !== "shutdown") expect(textOf(await h.run("text(42)"))).toContain("42");
  },
);

test("native timeout interrupts a script and leaves the next invocation usable", async () => {
  const h = await setup();
  const result = await h.call("codemode", {
    code: '// @options: {"timeout_ms":500}\ntext("entered"); while (true) {}',
  });
  expect(result.isError).toBe(true);
  expect(textOf(result)).toMatch(/timed out/i);
  expect(textOf(result)).toContain("entered");
  expect(textOf(await h.run("text(42);"))).toContain("42");
});
