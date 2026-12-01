import { posix } from "node:path";
import { randomUUID } from "node:crypto";
import { call } from "./ssh.js";

export function remoteFilePath(value, { allowRoot = false } = {}) {
  if (
    typeof value !== "string" ||
    !value.startsWith("/") ||
    value.length > 4096 ||
    /[\x00-\x1f\x7f]/.test(value) ||
    value.split("/").includes("..")
  ) {
    throw Error("Enter an absolute path without parent segments.");
  }
  const path = posix.normalize(value).replace(/\/$/, "") || "/";
  if (!allowRoot && path === "/")
    throw Error("Choose a path below the host root.");
  return path;
}

export function remoteFileName(name) {
  if (
    typeof name !== "string" ||
    !name ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    /[\x00-\x1f\x7f]/.test(name) ||
    Buffer.byteLength(name) > 255
  ) {
    throw Error("Invalid file or folder name.");
  }
  return name;
}

export async function requireMissing(channel, path) {
  try {
    await call(channel, "lstat", path);
  } catch (error) {
    if (error.code === 2) return;
    throw error;
  }
  throw Error("A file or folder already exists at " + path);
}

export async function uploadRemoteFile(channel, local, destination) {
  const staged = posix.join(
    posix.dirname(destination),
    ".sshdockercp-upload-" + randomUUID(),
  );
  try {
    await call(channel, "fastPut", local, staged, { mode: 0o600 });
    await requireMissing(channel, destination);
    // Standard SFTP rename rejects an existing destination, including a racing upload.
    await call(channel, "rename", staged, destination);
  } catch (error) {
    await call(channel, "unlink", staged).catch(() => {});
    throw error;
  }
}
