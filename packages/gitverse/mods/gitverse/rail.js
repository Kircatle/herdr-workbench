import { div, svg } from "gpui-kit";
import { v_flex } from "gpui-base";
import { checking, focused, nextCommand, openOverlay, run, shared, theme } from "herdr";
import { readAccounts } from "./accounts.js";
import { watchReviewCache } from "./review-cache.js";
import { resolveRemote, services } from "./hosts.js";
import { projectContext } from "./project.js";
import { cachedOrigin, formatTimestamp, originSnapshot } from "./origins.js";

export function openAccounts() {
  openOverlay({ mod: "gitverse", kind: "dialog", width: 660, height: 0.9, props: { accounts: true } });
}

export class Rail {
  constructor(cx) {
    this.generation = 0;
    if (checking()) return;
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        // A covered window may not render for seconds. Run pending jobs on
        // the mounted rail even when the originating dialog just closed.
        if (command === "open_space") this.reviews?.drain(cx);
        if (command === "submit_review") this.publishReviews?.(cx);
        if (command === "refresh_reviews") this.drainSync(cx);
        if (command === "accounts") openAccounts();
        if (command === "exit_review") {
          const api = globalThis[Symbol.for("herdr.git-reviews")], space = focused()?.space;
          (api?.opening?.(space) ?? api?.mode?.(space))?.exit();
        }
      }
    });
  }

  // Refresh may span several projects. Keep it alive on the rail after
  // the picker or the originating Changes pane is closed.
  background(work) {
    return new Promise((resolve, reject) => {
      this.syncJob = async cx => {
        try { resolve(await work(cx)); } catch (error) { reject(error); }
      };
      run("gitverse.refresh_reviews");
    });
  }

  drainSync(cx) {
    if (!this.syncJob) return;
    const job = this.syncJob;
    this.syncJob = null;
    cx.spawn(job);
  }

  detect(cx) {
    const context = projectContext();
    const accounts = shared("git-accounts.changed");
    const version = shared("git-reviews.origins.changed");
    const key = JSON.stringify([context?.on ?? null, context?.cwd, accounts]);
    if (key === this.key && version === this.version) return;
    this.version = version;
    const snapshot = cachedOrigin(context);
    // Refreshes of other projects must not trigger a new discovery here.
    if (key === this.key && !snapshot) return;
    if (accounts !== this.accounts) this.config = null;
    this.accounts = accounts;
    this.key = key;
    this.repo = null;
    const generation = ++this.generation;
    if (!context?.cwd) return;
    const show = (result, config) => {
      this.config = config;
      this.updatedAt = result.updatedAt;
      this.fetchedAt = result.fetchedAt;
      this.repo = resolveRemote(result.remotes.find(r => r.remote === "origin"), config.saved);
    };
    if (snapshot && this.config) return show(snapshot, this.config);
    cx.spawn(async cx => {
      try {
        const [result, config] = await Promise.all([snapshot ?? originSnapshot(context), this.config ?? readAccounts()]);
        if (generation !== this.generation) return;
        show(result, config);
        cx.notify();
      } catch { /* Show configuration errors in the dialog, never guess a host. */ }
    });
  }

  render(cx) {
    if (!checking()) {
      this.drainSync(cx);
      this.publishReviews?.(cx);
      this.reviews?.drain(cx);
      this.detect(cx);
      watchReviewCache(cx);
    }
    const repo = this.repo;
    if (!repo) return div();
    const service = services[repo.profile.kind], t = theme();
    return v_flex().size_full().items_center().justify_center()
      .child(v_flex().id("git-reviews-origin").size(36).items_center().justify_center()
        .rounded(8).text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
        .tooltip(service.name + " · " + repo.owner + "/" + repo.repo + " · Reviews and branches · " +
          (this.fetchedAt ? "Last fetch " : "Origin checked ") + formatTimestamp(this.fetchedAt ?? this.updatedAt))
        .on_mouse_down("left", (_, cx) => cx.stop_propagation())
        .on_mouse_down("right", (_, cx) => { cx.stop_propagation(); openAccounts(); })
        .on_click(() => run("mod.open", { name: "gitverse" }))
        .child(svg("mods/gitverse/pull.svg").size(19))
        .child(div().text_size(10).font_semibold().child(service.mark)));
  }
}
