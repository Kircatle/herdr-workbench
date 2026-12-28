const message = error => String(error?.message ?? error).slice(0, 350);
const positive = n => Number.isSafeInteger(n) && n > 0;
const isOpen = pr => !pr.merged && (pr.state == null || pr.state === "open");

// The caller owns credentials, discussions, revision checks and persistence.
// Only a fresh Open page can put a request in the refresh queue.
export async function syncRepository(request, state, read, valid, partial, progress, options = {}) {
  function check() {
    if (!valid()) throw new Error("Git accounts changed. Reopen Git reviews.");
  }
  check();
  const info = state.needsInfo || !state.info?.full_name ? await request.info() : state.info;
  check();
  if (typeof info?.full_name !== "string" ||
      info.full_name.toLowerCase() !== (state.repo.owner + "/" + state.repo.repo).toLowerCase())
    throw new Error("The server returned a different repository. Check the owner and name.");

  const page = (state.filter ?? "open") === "open" ? state.page ?? 1 : 1;
  const issues = [], open = new Map(), openPages = new Map(), cards = new Map();
  let list, failure, complete = false;
  let { branches, branch } = state;
  async function load(index) {
    check();
    try {
      const result = await request.pulls("open", index);
      if (!Array.isArray(result?.items) || result.items.some(item => !positive(item?.number)))
        throw new Error("The server returned an invalid request list.");
      const data = result.items.every(isOpen) ? result : { ...result, items: result.items.filter(isOpen) };
      if (index <= 8) openPages.set(index, data);
      if (index === page) list = data;
      for (const item of data.items) open.set(item.number, item);
      return data;
    } catch (error) {
      if (index === page) failure = error;
      else issues.push("Open requests, page " + index + " · " + message(error));
    }
  }

  // Bitbucket Server needs the cursor supplied by the preceding page.
  // The requested Open page can be beyond the last page after closures.
  for (let index = 1; ; index++) {
    const size = open.size;
    const result = await load(index);
    if (!result) break;
    if (!result.hasMore) { complete = true; break; }
    if (open.size === size || index >= 150) {
      issues.push("Could not load all open requests. " +
        (open.size === size ? "The server repeated a page." : "Reached the 150-page limit."));
      break;
    }
  }
  if (!list && !failure) await load(page);

  // Public GitVerse reads have no side effects and can overlap discovery.
  // Other providers may publish line comments while reading a request.
  const overlap = request.refreshPull && state.mode !== "branches" && options.discovery;
  if (options.discovery && !overlap) await options.discovery;
  check();
  if (state.mode === "branches") {
    try {
      branches = await request.listBranches(state.branchPage ?? 1, state.query ?? "");
      branch = branches.items.find(item => item.name === state.branch?.name) ?? branches.items[0];
    } catch (error) {
      failure = error;
    }
  }

  // Prioritize the selected and visible rows only if they are still open.
  const jobs = new Map();
  const selected = open.get(state.pr?.number);
  if (selected) jobs.set(selected.number, selected);
  for (const item of list?.items ?? []) jobs.set(item.number, open.get(item.number));
  for (const item of open.values()) jobs.set(item.number, item);

  const total = jobs.size;
  let done = 0;
  check();
  progress?.(done, total);
  async function worker(queue) {
    while (valid()) {
      const item = queue.next().value;
      if (!item) return;
      const { number } = item;
      if (!jobs.delete(number)) continue;
      try {
        const { pr, discussion, warning } = await read(item, options.previous?.get(number));
        if (!valid()) return;
        if (pr?.number !== number) throw new Error("The server returned a different request.");
        // A request may close between listing and reading its details.
        if (!isOpen(pr)) open.delete(number);
        else {
          cards.set(number, { pr, discussion, ready: true });
          if (warning) issues.push("#" + number + " · " + message(warning));
        }
      } catch (error) {
        if (number === selected?.number) failure = error;
        else issues.push("#" + number + " · " + message(error));
      }
      if (valid()) progress?.(++done, total);
    }
  }
  // Public GitVerse can verify quiet discussions with a small timeline
  // read. Give those two extra slots without increasing other concurrency.
  const quiet = request.refreshPull && [...jobs.values()].filter(pr =>
    pr.comments === 0 && pr.review_comments === 0).values();
  const all = jobs.values();
  const work = [worker(all), worker(all)];
  if (quiet) work.push(worker(quiet), worker(quiet));
  // A failed origin check must stop queued reads and prevent publication,
  // including partial updates. Drain in-flight reads before returning.
  if (overlap) work.push(overlap.catch(error => { jobs.clear(); throw error; }));
  const results = await Promise.allSettled(work);
  check();
  for (const result of results) if (result.status === "rejected") throw result.reason;
  if (failure) {
    // The picker must retain its last good page, but a different space in
    // this repository may have received a complete, verified comparison.
    if (cards.size) await partial?.({ repo: state.repo, info, cards, updatedAt: Date.now() });
    throw failure;
  }
  if (open.size !== total) {
    const prune = data => ({ ...data, items: data.items.filter(item => open.has(item.number)) });
    for (const [index, data] of openPages) openPages.set(index, prune(data));
    list = openPages.get(page) ?? prune(list);
  }
  // Only a complete traversal can retire cached patches for closed requests.
  return { info, list, filter: "open", page, openPages, open: complete ? open : null, cards, branches, branch, issues };
}
