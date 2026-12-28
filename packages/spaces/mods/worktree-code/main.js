import { View } from "gpui-kit";
import { props } from "herdr";
import { NewWorktree } from "./create.js";
import { WorktreeSettings } from "./settings.js";

export default class Worktree extends View {
  init(_props, cx) {
    const options = props() ?? {};
    this.creating = options.action === "new";
    this.child = this.creating ? new NewWorktree(options, cx) : new WorktreeSettings(options, cx);
  }

  render(cx) { return this.child.render(cx); }

  close() {
    if (this.creating) this.child.dispose();
    else this.child.close();
  }
}
