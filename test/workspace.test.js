import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { generateKeyPairSync, createHash } from "node:crypto";
import ssh2 from "ssh2";
import WebSocket from "ws";
import { once } from "node:events";
import { seal } from "../lib/security.js";

test("host switching rejects stale deployment, rollback, browsing and download requests", async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "sshdockercp-hosts-"));
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const fingerprint =
    "SHA256:" +
    createHash("sha256")
      .update(ssh2.utils.parseKey(privateKey).getPublicSSH())
      .digest("base64")
      .replace(/=+$/, "");
  const clients = [];
  const archive = Buffer.from([0, 0x74, 0x61, 0x72, 0xff]);
  const deployment = (number, status = "deployed") => ({
    id: "00000000-0000-4000-8000-" + String(number).padStart(12, "0"),
    profile: "host-a",
    container: "a".repeat(64),
    dest: "/var/www/html",
    status,
  });
  const oldest = deployment(1),
    middle = deployment(2),
    newest = deployment(3);
  const failed = deployment(4, "failed");
  const jobs = [failed, newest, middle, oldest];
  const remoteArchive = "/tmp/dockport-" + oldest.id + "/backup.tar";
  const remoteFiles = new Map();
  let terminalSize;
  const ssh = new ssh2.Server({ hostKeys: [privateKey] }, (client) => {
    clients.push(client);
    client.on("error", () => {});
    client.on("authentication", (ctx) => ctx.accept());
    client.on("ready", () =>
      client.on("session", (acceptSession) => {
        const session = acceptSession();
        session.on("pty", (accept, _reject, dimensions) => {
          terminalSize = dimensions;
          accept();
        });
        session.on("window-change", (_accept, _reject, dimensions) => {
          terminalSize = dimensions;
        });
        session.on("shell", (accept) => {
          const stream = accept();
          stream.on("error", () => {});
          stream.on("data", (data) => stream.write(data));
        });
        session.on("exec", (accept, _reject, { command }) => {
          const stream = accept();
          if (command.startsWith("docker container inspect ")) {
            stream.write(JSON.stringify([{ Destination: "/var/www/data" }]));
          } else if (command.startsWith("docker exec ")) {
            stream.write("./zeta\0./.config\0./app\0");
          }
          stream.exit(0);
          stream.end();
        });
        session.on("sftp", (accept) => {
          const channel = accept();
          const stat = (id, filename) => {
            if (filename === remoteArchive)
              channel.attrs(id, { mode: 0o100600, size: archive.length });
            else if (remoteFiles.has(filename)) {
              const item = remoteFiles.get(filename);
              channel.attrs(id, {
                mode: item ? 0o100600 : 0o040755,
                size: item?.length ?? 0,
              });
            } else channel.status(id, 2);
          };
          channel.on("LSTAT", stat);
          channel.on("STAT", stat);
          channel.on("MKDIR", (id, filename) => {
            if (remoteFiles.has(filename)) return channel.status(id, 4);
            remoteFiles.set(filename, null);
            channel.status(id, 0);
          });
          channel.on("RENAME", (id, source, dest) => {
            if (!remoteFiles.has(source) || remoteFiles.has(dest))
              return channel.status(id, 4);
            remoteFiles.set(dest, remoteFiles.get(source));
            remoteFiles.delete(source);
            channel.status(id, 0);
          });
          channel.on("RMDIR", (id, filename) => {
            if (
              [...remoteFiles.keys()].some((name) =>
                name.startsWith(filename + "/"),
              )
            )
              return channel.status(id, 4);
            remoteFiles.delete(filename);
            channel.status(id, 0);
          });
          channel.on("REMOVE", (id, filename) => {
            remoteFiles.delete(filename);
            channel.status(id, 0);
          });
          channel.on("OPEN", (id, filename, flags) => {
            if (flags & 2) remoteFiles.set(filename, Buffer.alloc(0));
            if (filename === remoteArchive || remoteFiles.has(filename))
              channel.handle(id, Buffer.from(filename));
            else channel.status(id, 2);
          });
          channel.on("FSETSTAT", (id) => channel.status(id, 0));
          channel.on("WRITE", (id, handle, offset, data) => {
            const filename = handle.toString();
            const prior = remoteFiles.get(filename);
            const content = Buffer.alloc(
              Math.max(prior.length, offset + data.length),
            );
            prior.copy(content);
            data.copy(content, offset);
            remoteFiles.set(filename, content);
            channel.status(id, 0);
          });
          channel.on("READ", (id, handle, offset, length) => {
            const filename = handle.toString();
            const data =
              filename === remoteArchive ? archive : remoteFiles.get(filename);
            if (offset < data.length)
              channel.data(id, data.subarray(offset, offset + length));
            else channel.status(id, 1);
          });
          channel.on("CLOSE", (id) => channel.status(id, 0));
        });
      }),
    );
  });
  let app;
  try {
    await new Promise((resolve) => ssh.listen(0, "127.0.0.1", resolve));
    const profiles = ["host-a", "host-b"].map((id) => ({
      id,
      name: id,
      host: "127.0.0.1",
      port: ssh.address().port,
      username: "test",
      password: "dummy",
      fingerprint,
    }));
    await fs.writeFile(
      path.join(temp, "vault.json"),
      seal(
        { profiles, jobs, destinations: {} },
        "temporary host test passphrase",
      ),
    );
    const portServer = net.createServer();
    await new Promise((r) => portServer.listen(0, "127.0.0.1", r));
    const port = portServer.address().port;
    await new Promise((r) => portServer.close(r));
    app = spawn(process.execPath, ["server.js"], {
      env: { ...process.env, PORT: String(port), DOCKPORT_DATA: temp },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await new Promise((resolve, reject) => {
      app.stdout.once("data", resolve);
      app.once("error", reject);
      app.once("exit", (c) => reject(Error("Server exited " + c)));
    });
    const base = `http://127.0.0.1:${port}/api/`,
      bootstrap = await fetch(base + "bootstrap");
    const cookie = bootstrap.headers.get("set-cookie").split(";")[0];
    async function request(route, body, expected, method = "POST") {
      const headers = { cookie, "x-dockport": "1" };
      if (expected) headers["x-dockport-host"] = expected;
      return fetch(
        base + route,
        body === undefined
          ? { headers }
          : {
              method,
              headers: { ...headers, "content-type": "application/json" },
              body: JSON.stringify(body),
            },
      );
    }
    assert.equal(
      (
        await request("unlock", {
          passphrase: "temporary host test passphrase",
        })
      ).status,
      200,
    );
    assert.equal((await request("connect", { id: "host-a" })).status, 200);
    assert.equal((await request("state", undefined, "host-a")).status, 200);
    const terminalUrl = `ws://127.0.0.1:${port}/api/terminal?profile=host-a&cols=90&rows=30`;
    const rejectedTerminal = new WebSocket(terminalUrl, {
      headers: { cookie, origin: "http://other.example" },
    });
    await assert.rejects(once(rejectedTerminal, "open"), /403/);
    const terminal = new WebSocket(terminalUrl, {
      headers: { cookie, origin: `http://127.0.0.1:${port}` },
    });
    const [ready, isBinary] = await once(terminal, "message");
    assert.equal(isBinary, false);
    assert.deepEqual(JSON.parse(ready.toString()), { type: "ready" });
    assert.equal(terminalSize.cols, 90);
    assert.equal(terminalSize.rows, 30);
    terminal.send(JSON.stringify({ type: "resize", cols: 110, rows: 42 }));
    const input = Buffer.from([0x61, 0x03, 0x0d]);
    terminal.send(input);
    const [echo, binary] = await once(terminal, "message");
    assert.ok(binary);
    assert.deepEqual(echo, input);
    assert.equal(terminalSize.cols, 110);
    assert.equal(terminalSize.rows, 42);
    const fileAction = (operation, values) =>
      request("files/action", { operation, ...values }, "host-a");
    assert.equal((await fileAction("mkdir", { path: "/testing" })).status, 200);
    const upload = () => {
      const form = new FormData();
      form.set("path", "/testing");
      form.set("names", JSON.stringify(["résumé.txt"]));
      form.append("files", new Blob(["sample transfer"]), "sample.txt");
      return fetch(base + "files/upload", {
        method: "POST",
        headers: { cookie, "x-dockport": "1", "x-dockport-host": "host-a" },
        body: form,
      });
    };
    assert.deepEqual(await upload().then((res) => res.json()), { uploaded: 1 });
    assert.equal((await upload()).status, 400);
    assert.equal(
      (await fileAction("delete", { path: "/testing", confirm: true })).status,
      400,
    );
    const originalFile = "/testing/résumé.txt";
    assert.equal(
      (
        await fileAction("rename", {
          path: originalFile,
          destination: "/testing/final.txt",
        })
      ).status,
      200,
    );
    const file = await request(
      "download?profile=host-a&path=/testing/final.txt",
    );
    assert.equal(await file.text(), "sample transfer");
    assert.equal(
      (await fileAction("delete", { path: "/testing/final.txt" })).status,
      400,
    );
    assert.equal(
      (
        await fileAction("delete", {
          path: "/testing/final.txt",
          confirm: true,
        })
      ).status,
      200,
    );
    assert.equal(
      (await fileAction("delete", { path: "/testing", confirm: true })).status,
      200,
    );
    const backup = (id) => "jobs/" + id + "/backup?profile=host-a";
    const deleteRecord = (id) =>
      request("jobs/" + id, { confirm: "DELETE RECORD" }, "host-a", "DELETE");
    const head = await fetch(base + backup(oldest.id), {
      method: "HEAD",
      headers: { cookie, "x-dockport": "1" },
    });
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get("content-length")), archive.length);
    const downloaded = await request(backup(oldest.id) + "&path=/unrelated");
    assert.equal(downloaded.status, 200);
    assert.match(
      downloaded.headers.get("content-disposition"),
      /attachment;.*\.tar/,
    );
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), archive);
    assert.equal((await request(backup(failed.id))).status, 404);
    const crossHost = await request(
      "jobs/" + oldest.id + "/backup?profile=host-b",
    );
    assert.equal(crossHost.status, 400);
    assert.equal((await deleteRecord(newest.id)).status, 400);
    assert.equal((await deleteRecord(middle.id)).status, 400);
    assert.equal((await deleteRecord(oldest.id)).status, 200);
    assert.equal((await deleteRecord(failed.id)).status, 200);
    const remaining = await request("state", undefined, "host-a").then((res) =>
      res.json(),
    );
    assert.deepEqual(
      remaining.jobs.map((job) => [job.id, job.recordDeletable]),
      [
        [newest.id, false],
        [middle.id, true],
      ],
    );
    assert.equal((await request(backup(oldest.id))).status, 400);
    const directoryRoute = "containers/" + "a".repeat(64) + "/directories";
    const folders = await request(
      directoryRoute + "?path=/var/www/html/",
      undefined,
      "host-a",
    );
    assert.equal(folders.status, 200);
    assert.deepEqual(await folders.json(), {
      path: "/var/www/html",
      folders: [".config", "app", "zeta"],
      selectionError: null,
    });
    const mounted = await request(
      directoryRoute + "?path=/var/www",
      undefined,
      "host-a",
    );
    assert.match((await mounted.json()).selectionError, /intersects a mount/);
    const invalid = await request(
      directoryRoute + "?path=/var/../etc",
      undefined,
      "host-a",
    );
    assert.equal(invalid.status, 400);
    const terminalClosed = once(terminal, "close");
    assert.equal((await request("connect", { id: "host-b" })).status, 200);
    await terminalClosed;
    for (const route of ["deploy", "jobs/unknown/rollback"]) {
      const stale = await request(route, {}, "host-a");
      assert.equal(stale.status, 400);
      assert.match((await stale.json()).error, /host changed/);
      const missing = await request(route, {});
      assert.equal(missing.status, 400);
      assert.match((await missing.json()).error, /expected host is missing/);
    }
    for (const route of [
      "browse?path=/",
      "containers",
      directoryRoute,
      "state",
      "download?path=/etc/passwd&profile=host-a",
    ]) {
      const stale = await request(route, undefined, "host-a");
      assert.equal(stale.status, 400);
      assert.match((await stale.json()).error, /host changed/);
    }
    assert.equal((await request("state", undefined, "host-b")).status, 200);
    const profileB = {
      name: "Renamed host B",
      host: "127.0.0.1",
      port: ssh.address().port,
      username: "test",
    };
    const renamed = await request(
      "profiles/host-b",
      profileB,
      undefined,
      "PATCH",
    );
    assert.equal(renamed.status, 200);
    assert.deepEqual(await renamed.json(), {
      id: "host-b",
      connected: "host-b",
    });
    const edited = await request(
      "profiles/host-b",
      { ...profileB, password: "dummy replacement" },
      undefined,
      "PATCH",
    );
    assert.equal(edited.status, 200);
    assert.deepEqual(await edited.json(), { id: "host-b", connected: null });
    assert.equal((await request("connect", { id: "host-b" })).status, 200);
    const deleted = await request("profiles/host-b", {}, undefined, "DELETE");
    assert.equal(deleted.status, 200);
    assert.deepEqual(await deleted.json(), { connected: null });
    assert.equal((await request("connect", { id: "host-b" })).status, 400);
    assert.equal((await request("connect", { id: "host-a" })).status, 200);
  } finally {
    if (app && !app.killed) {
      const exited = new Promise((r) => app.once("exit", r));
      app.kill();
      await exited;
    }
    for (const client of clients) client.end();
    await new Promise((r) => ssh.close(r));
    await fs.rm(temp, { recursive: true, force: true });
  }
});
