// GitLab note webhook ("Comments" events). GitLab sends the secret you typed under "Secret token" in the header X-Gitlab-Token.
// Pure helpers; web APIs only.
import { timingSafeEqual } from "./core.ts";

/** Constant-time compare of the header with GITLAB_WEBHOOK_TOKEN. No secret set = nothing passes. */
export function verifyGitlabToken(secret: string | undefined, header: string | null | undefined): boolean {
  if (!secret || typeof header !== "string" || header === "") return false;
  return timingSafeEqual(secret, header);
}

export type GitlabParsed = { kind: "command"; userIds: string[]; noteId: string; text: string } | { kind: "ignore" };
/** A new note (comment) from a person that starts with /syok or @syok. Anything else (edits, other events, bots) is ignored.
 * The writer's numeric id AND username are both offered, so ALLOWED_GITLAB_USERS can hold either. */
export function parseGitlabNote(j: any): GitlabParsed {
  const ignore: GitlabParsed = { kind: "ignore" };
  if (!j || typeof j !== "object" || j.object_kind !== "note") return ignore;
  const a = j.object_attributes;
  if (!a || typeof a !== "object" || typeof a.note !== "string") return ignore;
  if (a.action !== undefined && a.action !== "create") return ignore; // update = an edit of an old note
  if (a.system === true || a.system === "true") return ignore; // GitLab's own system notes
  const ids = [j.user?.id, j.user?.username].map((x: unknown) => (typeof x === "number" || typeof x === "string" ? String(x) : "")).filter((x) => /^[A-Za-z0-9._-]{1,100}$/.test(x));
  if (ids.length === 0) return ignore;
  const m = /^\s*[@/]syok(?![A-Za-z0-9_-])/i.exec(a.note);
  if (!m) return ignore;
  const noteId = typeof a.id === "number" || typeof a.id === "string" ? String(a.id) : "";
  return { kind: "command", userIds: ids, noteId: /^\d{1,20}$/.test(noteId) ? noteId : "", text: a.note.slice(m[0].length).trim() };
}
