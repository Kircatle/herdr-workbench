// Tabs always run on their space's machine. In a local SSH stand-in, the
// agent reads that folder's AGENTS.md and works through hc on the real host.
const inside = (path, root) => path === root || path?.startsWith(root === "/" ? "/" : root + "/");

export function launchTarget(space, machine, root, mappings) {
  if (!space || !root?.startsWith("/")) return null;
  const on = space.machine ?? null;
  let folder = root;
  if (on !== machine) {
    if (on !== null || !machine) return null;
    const entry = Object.entries(mappings ?? {}).find(([base, remote]) =>
      base && inside(space.folder, base) && remote?.machine === machine && remote.root === root);
    if (!entry) return null;
    folder = entry[0];
  }
  return { space: space.id, on, folder, machine, root };
}

export const MODES = { explore: "Explore", implement: "Implement", verify: "Verify" };

export function defaultMode(item) {
  if (item?.kind !== "active") return null;
  if (!item.total) return "explore";
  return item.done < item.total ? "implement" : "verify";
}

export function initialTask(target, name, mode, spec) {
  const where = target.on === target.machine ? "" :
    `Follow AGENTS.md here. Use hc to work only on machine ${JSON.stringify(target.machine)} in ${JSON.stringify(target.root)}. `;
  const change = `OpenSpec change ${JSON.stringify(name)} (openspec/changes/${name}/)`;
  const source = spec ? JSON.stringify(spec) : "the specs/ directory";
  const language = `Before your first reply, identify the main language of the spec text in ${source} within this change. Ignore code and template headings. If unclear, check proposal.md, then tasks.md. Use that language for all replies, questions, progress updates and the final report.`;
  const task = {
    explore: `Explore ${change} using openspec-explore. Read the change and relevant code. Report open questions, risks and next steps. Do not edit files.`,
    implement: `Implement ${change} using openspec-apply-change. Check OpenSpec status and apply instructions first. If blocked, report what is missing and stop. Read the change context, complete the remaining tasks, update their checkboxes and run relevant tests. Report progress and blockers. Do not archive the change.`,
    verify: `Verify ${change} using openspec-verify-change. Compare the implementation and tests with the requirements, scenarios and tasks. Report gaps with file references. Do not edit files or archive the change.`,
  }[mode];
  return where + task + "\n\n" + language;
}

// Links do not authorize sending a message. They only identify a pane for
// navigation and status. A pane id survives tab renames and split changes.
export function linkableAgents(target, agents, panes) {
  const inProject = new Set(panes.filter(p => inside(p.cwd, target.folder)).map(p => p.pane));
  return agents.filter(a => a.space === target.space && inProject.has(a.pane));
}

export function linkKey(target, name) {
  return JSON.stringify([target.space, target.machine, target.root, name]);
}

// Herdr's run() returns no id. Accept only a newly created, explicitly
// named tab from the requested space, even if two folders share a change name.
export function launchedPane(pending, spaces, panes) {
  const space = spaces.find(s => s.id === pending.target.space);
  const tabs = space?.tabs.filter(t => t.name === pending.title && !pending.before.has(t.id)) ?? [];
  if (tabs.length !== 1) return null;
  return panes.find(p => p.tab === tabs[0].id && p.terminal) ?? null;
}
