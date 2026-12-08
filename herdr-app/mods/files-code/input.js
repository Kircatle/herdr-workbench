import { appHome, exec, writeTextFile } from "herdr";

export async function helperCall(args, timeout = 60000) {
  const helper = appHome() + "/mods/files-code/remote_save.py";
  const result = await exec("python3", ["-IB", helper, ...args], { timeout });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "File operation failed");
  return result.stdout.trim();
}

// Herdr exec has no stdin parameter. Keep the buffer out of argv and out of the project.
export async function withInput(text, action) {
  const stage = await helperCall(["stage"]);
  try {
    await writeTextFile(stage, text, "");
    return await action(stage);
  } finally {
    await helperCall(["clean", stage]);
  }
}
