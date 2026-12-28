const pageSize = 50; // GitVerse's maximum for /branches.

export function validBranchName(name) {
  return typeof name === "string" && name !== "HEAD" && !name.startsWith("-") &&
    !name.endsWith(".") && !name.includes("..") && !name.includes("@{") &&
    !/[\x00-\x20\x7f~^:?*\[\\]/.test(name) &&
    name.split("/").every(part => part && !part.startsWith(".") && !part.endsWith(".lock"));
}

export function hasCommit(branch) {
  const sha = branch?.commit?.sha;
  return typeof sha === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha);
}

export async function listBranches(request, page = 1, query = "") {
  if (!Number.isSafeInteger(page) || page < 1) throw new Error("Invalid branch page.");
  const filter = query ? "&q=" + encodeURIComponent(query) : "";
  const items = await request("GET", "/branches?page=" + page + "&per_page=" + pageSize + filter);
  if (!Array.isArray(items) || !items.every(b => typeof b?.name === "string" && hasCommit(b))) {
    throw new Error("GitVerse returned an invalid branch list.");
  }
  return { items, hasMore: items.length === pageSize };
}

export async function getBranch(request, name) {
  if (!validBranchName(name)) throw new Error("Invalid branch name.");
  const branch = await request("GET", "/branches/" + encodeURIComponent(name));
  if (branch?.name !== name || !hasCommit(branch)) throw new Error("Could not verify the branch on GitVerse.");
  return branch;
}

export async function createBranch(request, name, source) {
  if (!validBranchName(name) || name.startsWith("refs/")) throw new Error("Enter a valid branch name without refs/.");
  if (!hasCommit(source)) throw new Error("Select a source branch with a commit.");
  return request("POST", "/git/refs", { ref: "refs/heads/" + name, sha: source.commit.sha });
}

export function canDeleteBranch(branch, defaultBranch) {
  return validBranchName(defaultBranch) && branch?.protected === false && branch.name !== defaultBranch &&
    validBranchName(branch.name) && hasCommit(branch);
}

export async function deleteBranch(request, branch, defaultBranch) {
  if (!canDeleteBranch(branch, defaultBranch)) throw new Error("Cannot delete this branch.");
  // GitVerse blocks default and protected branches but accepts no expected
  // SHA on DELETE. Recheck the displayed tip immediately before deleting.
  const { name, commit: { sha } } = branch;
  const current = await getBranch(request, name);
  if (!canDeleteBranch(current, defaultBranch) || sha !== current.commit.sha) {
    throw new Error("The branch changed. Refresh the list and review the new tip before deleting.");
  }
  // Unlike GET /branches/{branch}, DELETE expects literal separators in the ref.
  const path = name.split("/").map(encodeURIComponent).join("/");
  return request("DELETE", "/git/refs/heads/" + path);
}
