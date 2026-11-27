import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Tests must load assets from their local Pi dependency, not the launching Pi installation.
delete process.env.PI_PACKAGE_DIR;

// Gate and reviewer integration tests must never add measurements to the user's ledger.
const testAgentDir = mkdtempSync(join(tmpdir(), "pi-bites-vitest-"));
process.once("exit", () => rmSync(testAgentDir, { recursive: true, force: true }));

export default { test: { env: { PI_CODING_AGENT_DIR: testAgentDir } } };
