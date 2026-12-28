import { functionsFrom } from "./mod-view.mjs";
import { unpublished } from "../packages/gitverse/mods/gitverse/published.js";

const dir = new URL("../packages/gitverse/mods/gitverse/", import.meta.url);
const diff = functionsFrom(new URL("gitverse-diff.js", dir), {}, ["oid"]);
export const history = {
  unpublished,
  ...functionsFrom(new URL("gitverse-commits.js", dir), { ...diff }, ["gitverseCommits"]),
  ...functionsFrom(new URL("gitverse-timeline.js", dir), { ...diff }, ["gitverseTimeline", "sinceReview"]),
};
