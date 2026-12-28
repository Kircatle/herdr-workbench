export const inlineSummary = count => count + (count === 1 ? " inline comment." : " inline comments.");
const inline = item => item.target?.line && !item.target.reply;

// A review belongs to one immutable comparison. Only an opaque ID and a
// redraw counter cross Herdr's persisted props/shared-state boundary.
export class ReviewBatch {
  constructor(repo, pr, check, notify) {
    this.repo = repo;
    this.pr = pr;
    this.check = check;
    this.version = 0;
    this.notify = () => { this.version++; notify(); };
    this.active = true;
    this.items = [];
    this.next = 0;
    this.rejected = new Set();
    this.heading = { id: 0 };
  }

  // GitHub requires a body even when the review contains only line comments.
  // Show the exact text before posting and let the reviewer replace it.
  get summary() {
    if (this.repo.profile.kind !== "github") return;
    const count = this.items.filter(inline).length;
    if (!count) return;
    this.heading.body = this.customSummary ?? inlineSummary(count);
    return this.heading;
  }

  editable(item) {
    this.check();
    if (!this.active || this.sending || (item && !this.items.includes(item)))
      throw new Error("This review changed. Check the remaining comments.");
  }

  add(body, target) {
    this.editable();
    if (!body.trim()) throw new Error("Write a comment first.");
    this.items.push({ id: ++this.next, body, target: target && { ...target } });
    this.notify();
  }

  update(item, body, target = item.target) {
    const summary = item === this.summary;
    this.editable(summary ? null : item);
    if (!body.trim()) throw new Error("Write a comment first.");
    if (summary) this.customSummary = body;
    else this.items[this.items.indexOf(item)] = { ...item, body, target };
    if (!target) this.rejected.delete(item.id);
    this.notify();
  }

  remove(item) {
    this.editable(item);
    this.items.splice(this.items.indexOf(item), 1);
    this.rejected.delete(item.id);
    this.notify();
  }

  discard() {
    this.editable();
    this.items = [];
    this.active = false;
    this.notify();
  }

  // Lock synchronously, even when the persistent rail hasn't picked up the
  // job yet. A second click or a second dialog cannot enqueue the same POST.
  prepare() {
    this.editable();
    if (!this.items.length) throw new Error("Add a comment first.");
    this.total = this.items.length;
    this.confirmed = 0;
    this.sending = true;
    this.error = null;
    this.rejected.clear();
    this.notify();
  }

  async publish(connect, refresh) {
    if (!this.sending || this.jobId) return;
    const id = this.jobId = {};
    let request, pending;
    try {
      this.check();
      request = await connect();
      if (id !== this.jobId) return;
      this.check();
      // GitHub can publish all inline comments as one review. Standalone
      // discussion posts and replies have separate provider endpoints.
      if (request.commentBatch) {
        pending = this.items.filter(inline);
        if (pending.length) {
          await request.commentBatch(this.pr, pending, this.summary?.body);
          if (id !== this.jobId) return;
          this.items = this.items.filter(item => !inline(item));
          this.customSummary = null;
          this.confirmed += pending.length;
          this.notify();
        }
      }
      while (this.items.length) {
        this.check();
        const item = this.items[0];
        pending = [item];
        await request.comment(this.pr, item.body, item.target, true);
        if (id !== this.jobId) return;
        this.items.shift();
        this.confirmed++;
        this.notify();
      }
    } catch (error) {
      if (id !== this.jobId) return;
      this.error = String(error?.message ?? error).slice(0, 350);
      if (error?.status === 400 || error?.status === 422) {
        for (const item of pending ?? []) if (item.target?.line) this.rejected.add(item.id);
      }
    } finally {
      // A thread read can fail after successful writes. Never offer to
      // resubmit confirmed comments or silently retry an uncertain write.
      if (id === this.jobId && this.confirmed) {
        try { this.check(); await refresh(request); } catch { /* Refresh manually. */ }
      }
      if (id === this.jobId) this.finish();
    }
  }

  finish() {
    this.jobId = this.interrupt = null;
    this.active = !!this.items.length;
    this.sending = false;
    this.notify();
  }
}
