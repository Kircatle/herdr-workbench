import { functionsFrom } from "./mod-view.mjs";

const mod = new URL("../packages/gitverse/mods/gitverse/", import.meta.url);

export function refreshHost(host) {
  const sync = functionsFrom(new URL("sync.js", mod), {}, ["syncRepository"]);
  const services = {
    readAccounts: async () => ({ saved: [] }), savedRepositories: async () => [],
    ...host, ...sync,
  };
  const refresh = functionsFrom(new URL("refresh.js", mod), services, ["remoteKey", "refreshRepositories"]);
  const { fingerprint } = functionsFrom(new URL("review-restore.js", mod), {}, ["fingerprint"]);
  return {
    ...refresh,
    cachedPatch() {}, preloadReviews() {}, restoreOpenPage: async (_, state) => state,
    ...functionsFrom(new URL("updates.js", mod), { setShared() {}, ...services, ...refresh, fingerprint },
      ["recordVersions", "updatesFor"]),
    readAccounts: services.readAccounts, resolveRemote: services.resolveRemote,
    refreshOrigins: host.refreshOrigins ?? (async contexts => {
      const checked = new Map(), issues = [];
      for (const ctx of contexts) {
        try {
          const snapshot = await host.originSnapshot?.(ctx, true);
          if (snapshot) checked.set(JSON.stringify([ctx.on ?? null, ctx.cwd]), snapshot);
        } catch (e) { issues.push(e.message); }
      }
      return { checked, issues };
    }),
  };
}
