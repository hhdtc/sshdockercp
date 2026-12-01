import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { generateKeyPairSync, createHash } from "node:crypto";
import ssh2 from "ssh2";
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
  const ssh = new ssh2.Server({ hostKeys: [privateKey] }, (client) => {
    clients.push(client);
    client.on("error", () => {});
    client.on("authentication", (ctx) => ctx.accept());
    client.on("ready", () =>
      client.on("session", (accept) =>
        accept().on("exec", (accept) => {
          const stream = accept();
          stream.exit(0);
          stream.end();
        }),
      ),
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
        { profiles, jobs: [], destinations: {} },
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
    async function request(route, body, expected) {
      const headers = { cookie, "x-dockport": "1" };
      if (expected) headers["x-dockport-host"] = expected;
      return fetch(
        base + route,
        body === undefined
          ? { headers }
          : {
              method: "POST",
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
    assert.equal((await request("connect", { id: "host-b" })).status, 200);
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
      "state",
      "download?path=/etc/passwd&profile=host-a",
    ]) {
      const stale = await request(route, undefined, "host-a");
      assert.equal(stale.status, 400);
      assert.match((await stale.json()).error, /host changed/);
    }
    assert.equal((await request("state", undefined, "host-b")).status, 200);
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
