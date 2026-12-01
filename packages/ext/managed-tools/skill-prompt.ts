import {
  formatSkillsForPrompt,
  type BuildSystemPromptOptions,
} from "@earendil-works/pi-coding-agent";

/** Pi 1.4 only advertises skills for its built-in read and bash tools. */
export function managedSkillSection({
  selectedTools,
  hiddenTools,
  skills,
  sections,
  forceSystemPrompt,
}: BuildSystemPromptOptions): string | undefined {
  if (
    !selectedTools?.includes("exec_command") ||
    selectedTools.includes("read") ||
    selectedTools.includes("bash") ||
    sections?.skills !== undefined ||
    forceSystemPrompt !== undefined
  )
    return;

  if (
    hiddenTools?.includes("exec_command") &&
    (!selectedTools.includes("codemode") || hiddenTools.includes("codemode"))
  )
    return;

  return formatSkillsForPrompt(skills ?? [], "indirect").trim() || undefined;
}

/** /context can preview a section even before Pi has prepared the first run. */
export function previewManagedSkills(systemPrompt: string, options: BuildSystemPromptOptions) {
  const section = managedSkillSection(options);
  return section && !systemPrompt.includes("<skills>\n" + section + "\n</skills>")
    ? `${systemPrompt}\n\n<skills>\n${section}\n</skills>`
    : systemPrompt;
}
