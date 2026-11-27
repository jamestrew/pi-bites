import { getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { buildAutoModeReport } from "../packages/ext/automode/report.js";
import { readDenialTrace } from "../packages/ext/automode/denial-trace.js";
import { markUnnecessaryDenial } from "../packages/ext/bash-gate/telemetry.js";

async function main() {
  const { values } = parseArgs({
    options: {
      "mark-unnecessary": { type: "string" },
      "show-denial": { type: "string" },
      "session-dir": { type: "string", multiple: true },
    },
  });
  if (values["show-denial"] !== undefined && values["mark-unnecessary"] !== undefined) {
    console.error("Use --show-denial and --mark-unnecessary in separate commands.");
    process.exitCode = 1;
    return;
  }
  if (values["show-denial"] !== undefined) {
    const trace = await readDenialTrace(values["show-denial"]);
    if (!trace) {
      console.error("Local denial trace not found.");
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify(trace, null, 2));
    return;
  }
  if (values["mark-unnecessary"]) {
    if (!(await markUnnecessaryDenial(values["mark-unnecessary"]))) {
      console.error("Reviewer denial not found.");
      process.exitCode = 1;
      return;
    }
    console.log("Marked denial as unnecessary.");
    return;
  }
  const agentDir = getAgentDir();
  const configured = SettingsManager.create(process.cwd(), agentDir).getSessionDir();
  const directories = new Set([
    join(agentDir, "sessions"),
    ...(configured ? [configured] : []),
    ...(process.env.PI_CODING_AGENT_SESSION_DIR ? [process.env.PI_CODING_AGENT_SESSION_DIR] : []),
    ...(values["session-dir"] ?? []),
  ]);
  console.log(JSON.stringify(await buildAutoModeReport([...directories]), null, 2));
}

if (import.meta.main) await main();
