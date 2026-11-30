import {
  formatSkillsForPrompt,
  type BuildSystemPromptOptions,
} from "@earendil-works/pi-coding-agent";

/** Pi advertises skills only for its built-in read and bash tools. */
export function withManagedSkills(
  systemPrompt: string,
  { selectedTools, hiddenTools, skills, sections }: BuildSystemPromptOptions,
): string {
  if (
    !selectedTools?.includes("exec_command") ||
    selectedTools.includes("read") ||
    selectedTools.includes("bash") ||
    sections?.skills !== undefined ||
    systemPrompt.includes("<available_skills>")
  )
    return systemPrompt;

  if (
    hiddenTools?.includes("exec_command") &&
    (!selectedTools.includes("codemode") || hiddenTools.includes("codemode"))
  )
    return systemPrompt;

  const catalog = formatSkillsForPrompt(skills ?? [], "indirect").trim();
  return catalog ? `${systemPrompt}\n\n<skills>\n${catalog}\n</skills>` : systemPrompt;
}
