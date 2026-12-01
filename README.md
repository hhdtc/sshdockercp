# sshdockercp

A local Node.js web app for verified SSH connections, SFTP browsing and recoverable Docker project updates. Run it on your workstation or on the SSH host itself.

## Host workspace

Saved hosts appear in the searchable left sidebar. Click a host to connect, then open **Deploy files**, **Host files**, or **Terminal**. Use **Connection** or the host's settings button to update or delete its saved connection. **Add host** opens a separate page. The app remembers the deployment directory per host and container.

The interface follows the project-local [UI/UX Pro Max skill](.agents/skills/ui-ux-pro-max/SKILL.md) from [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill). Its developer-tool guidance is recorded in [the design system](design-system/sshdockercp/MASTER.md): dark minimal surfaces, explicit navigation states, self-hosted IBM Plex Sans / JetBrains Mono, SVG icons and responsive layouts. The bundled skill includes its upstream license and revision and is available to Codex on subsequent turns.

### SSH terminal and SFTP

After connecting to a host, select **Terminal** and click **Open terminal** to start an interactive SSH shell with the saved user's permissions. The terminal supports interactive programs, Ctrl+C, and window resizing. Use **Disconnect** or type `exit` to close the shell. Switching hosts or locking the vault closes the terminal session.

In **Host files**, enter an absolute path or open a folder. Click a file name to download it. Use **Upload files** or **New folder** to add items, **Rename** to change a name or move an item to an absolute path, and **Delete** to remove a file or empty folder after confirmation. Uploads and moves reject existing destinations.

## Run

### Docker Compose

With Docker Engine and the Compose plugin running, start the app from the repository root.

```sh
docker compose up --build -d
```

Open [http://127.0.0.1:3210](http://127.0.0.1:3210). If that port is already in use, set `SSHDOCKERCP_PORT` in your shell or a local `.env` file and open the corresponding port on `127.0.0.1`.

The app runs as an unprivileged user inside the container. Compose publishes the browser port to host loopback and keeps the encrypted vault, saved connections, and deployment history in a named volume. The Compose instance starts with its own vault. Ordinary container recreation and `docker compose down` preserve the volume. See the [Docker port publishing guide](https://docs.docker.com/engine/network/port-publishing/) and [Docker volume guide](https://docs.docker.com/engine/storage/volumes/).

Connect to your target SSH host by name or IP address. To reach the Docker host itself from the app container, use `host.docker.internal` and make sure SSH listens on a reachable host address. The app sends Docker commands over SSH to the target host.

```sh
docker compose logs sshdockercp
docker compose down
```

### Run with Node.js

Requires Node.js 22+.

```sh
npm ci
npm start
```

Open **http://127.0.0.1:3210**. Create a vault passphrase, add or import a connection, and connect. First use reports the server fingerprint without sending authentication credentials. Verify it through your administrator or server console before trusting it. For example, the server administrator can run `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub -E sha256` for an Ed25519 host key; verify the key type actually offered by the server.

The native server defaults to IPv4 loopback. `PORT` changes the port. The encrypted vault defaults to `~/.dockport/vault.json`. Use `DOCKPORT_DATA` to set a different private data directory. On Windows, keep it in your private user profile with restricted NTFS permissions. `.dockport/` is ignored by Git for local development.

When running on the remote host, use SSH port forwarding rather than exposing the server:

```sh
ssh -L 3210:127.0.0.1:3210 deploy@your-host
```

Start the app on that host, then open http://127.0.0.1:3210 on your workstation. For the native Node app, a connection profile targeting `127.0.0.1` connects the app to that same host. For Compose, use `host.docker.internal`.

## Walkthrough

These screenshots use a sample SSH host and container.

### Add and connect to a host

Unlock the vault and click **Add host** in the sidebar. Enter your SSH details or use **Import JSON** or **Import key file**. Click **Save host**, then select it from the sidebar to connect. Verify the host fingerprint before trusting it.

![The Add host page with a sample address, SSH settings, and the Save host button](docs/images/add-host.jpg)

### Choose a deployment directory

In **Deploy files**, select a running Docker container and click **Browse…** beside **Project directory**. Expand the branches, select the destination, and click **Use this directory**.

![The expanded container directory tree with /var/www/html/public selected](docs/images/directory-picker.jpg)

### Review and deploy

Click **Choose files** or **Choose folder**, then click **Review deployment**. Check the container and path. After enabling maintenance mode and pausing application writes, acknowledge the prompt and click **Proceed**.

![The Back up and deploy dialog showing the selected container, destination, and maintenance acknowledgement](docs/images/review-deployment.jpg)

### Check the result and manage backups

In **Deployment history**, click **Refresh history** to check the result. Use **Download backup** to save the archive or **Roll back** to restore the previous release. **Delete record…** appears on eligible older records and removes the history entry while preserving the remote backup.

![Deployment history showing status, backup download, rollback, and deletion controls on example releases](docs/images/deployment-history.jpg)

## Import credentials

The **Add host** page imports an OpenSSH/PEM private key file or a JSON object. Review the form, then save it to encrypt it. Replace the placeholder values below when importing locally.

```json
{
  "name": "PHP production",
  "host": "server.example.com",
  "port": 22,
  "username": "deploy",
  "privateKey": "-----BEGIN OPENSSH PRIVATE KEY-----\n...\n-----END OPENSSH PRIVATE KEY-----",
  "passphrase": "optional key passphrase",
  "fingerprint": "SHA256:verified-host-key-fingerprint"
}
```

Use `password` instead of `privateKey` for password authentication. Import files remain on your computer; the app does not delete them. Keep their plaintext copies secure. PuTTY PPK keys must first be converted to OpenSSH. SSH config files, agents, certificates and keyboard-interactive authentication are not implemented.

## Deploy a PHP update

1. Enable application maintenance mode and pause cron, queue workers and all writes to the project directory. Back up your database separately if your release changes it.
2. Connect to the host and select a running container. Its status and image are shown in the selector.
3. Click **Browse…** next to **Project directory**. Expand folders with the chevrons, select a row, and click **Use this directory**. The tree opens along the current path. You can also type an absolute path such as `/var/www/html`. The destination is remembered per host and full container ID when you deploy. A recreated container needs a new selection.
4. Choose files or a folder and review the destination. A folder selection **includes the selected top-level directory**: selecting `myproject` uploads `myproject/index.php` under the destination. To update `html/index.php`, choose `index.php` directly, or select the folder and target the appropriate parent. Empty directories are not uploaded.
5. Review and deploy. Matching files are overwritten; files absent from the upload are retained. Limits: 2,000 files, 100 MB per file, 512 MB per request.
6. Refresh history to check the result. Verify your PHP app and clear/reload OPcache as appropriate before ending maintenance mode.

The SSH host needs Linux/POSIX `sh`, `flock`, `tar`, `nohup`, Docker CLI, and permission to use Docker without an interactive sudo prompt. The container needs `sh`, `cp -a`, `mv`, `find`, `readlink -f`, `stat -c`, `chown` and `chmod`, and must allow root `docker exec`. GNU/Linux and common Alpine containers are intended targets; Windows containers are not supported.

## What happens

- Files travel over SFTP to a random mode-0700 `/tmp/dockport-<transaction>/payload` directory on the SSH host.
- Before changing the container, the app saves a Docker tar archive of the complete destination to **`$HOME/.dockport-recovery/<transaction>/backup.tar`** on that host. It validates that the archive can be listed. Keeping it outside `/tmp` avoids ordinary temporary-directory cleanup.
- The container's current project is cloned with `cp -a` to a sibling `.dockport-next-<transaction>` directory. `docker cp` overlays the staged files. Existing file ownership and modes are restored for overwritten files; new files use the project root owner and mode 0644, and new directories use that owner and mode 0755. Unchanged files retain their original metadata. Extended ACLs, capabilities and application-specific metadata need independent verification.
- Two directory renames move the previous directory to `.dockport-old-<transaction>` and the prepared directory to the destination. If the second rename fails normally, the script immediately restores the previous directory. A release marker prevents rollback against an unrelated later release.
- A detached host-side script survives SSH or browser disconnection after staging. A lock serializes sshdockercp mutations for that SSH user. History records phases, logs, and the location of the recovery script.

Docker copy behavior follows the [official Docker documentation](https://docs.docker.com/reference/cli/docker/container/cp/).

## Rollback and recovery

Use **Roll back** in deployment history, newest deployment first for each destination. It moves the current directory to `.dockport-replaced-<transaction>` and restores `.dockport-old-<transaction>`. Files added by the update disappear from the restored directory. The replaced tree remains available for manual inspection. A repeated rollback fails safely.

Use **Download backup** in deployment history to save the original `backup.tar` locally. **Delete record** removes a history entry from the vault and leaves the archive and recovery files on the SSH host. Failed or rolled-back entries can be removed. For deployments that still form a rollback chain, remove records from the oldest end once a newer deployment has succeeded.

If the app is unavailable, SSH to the same host as the same user and run:

```sh
sh "$HOME/.dockport-recovery/TRANSACTION_ID/rollback.sh"
```

The same folder holds `manifest.json`, `operation.log`, `phase`, and `backup.tar`. If the container was deleted/recreated or the retained sibling was removed, the script cannot restore it; an administrator must restore the tar archive to the correct replacement container after reviewing the manifest. Keep an independent off-host backup for host/disk loss. Backups are sensitive project data; restrict access and use encrypted storage as appropriate.

**No deployment process can guarantee nothing goes wrong.** The switch uses two renames, not an atomic exchange. There is a short interval with no destination, and a host crash or forced process kill during that interval can require the recovery script. Concurrent requests/writers can see inconsistent files or lose writes; maintenance mode is required. Database changes, external services, migrations, PHP caches, open file handles and filesystem changes made by another tool are not rolled back. There is no automatic application health check or automatic rollback based on HTTP health.

Mount points (including ancestors and descendants of mounts), symlinked paths, symlinks inside the project, and special files are rejected. For bind-mounted PHP projects, use a dedicated release-directory/symlink deployment strategy; this app deliberately refuses those updates. These checks cannot protect against an administrator changing mounts or files concurrently. Do not run independent deployment tools or multiple SSH users against the same project concurrently.

Backups, staging directories and retained trees are **not automatically deleted**. Budget disk space for the full project archive and a complete in-container copy, plus uploads. Keep recovery files until the release is verified. Clean up only specific reviewed transaction paths later; deleting a retained tree removes that rollback point. This tool is suitable for controlled deployments, and should be validated on a disposable copy of your own PHP container before production use.

## Credential and browser security

Saved connection details, secrets, destination preferences and history are encrypted together using AES-256-GCM with a random salt/nonce and scrypt-derived key. The passphrase is held only in app memory; restarting or locking requires it again. There is no passphrase recovery. Secrets are never returned by the profiles API or saved in browser local storage. Import fields are cleared after saving.

Host key pinning happens before SSH authentication. The app uses a random process-scoped HttpOnly SameSite=Strict cookie, exact loopback Host/Origin checks, required custom mutation headers, and a restrictive content security policy. The native server and the Compose port are reachable from host loopback by default. The app is designed for one local user. Other processes running as your OS user and a compromised browser or OS are outside its protection. Lock the vault when finished.

## Development and validation

```sh
npm run check
npm test
npm audit
npm run secrets:check
npm run setup:hooks
```

Tests cover authenticated encryption, path/shell validation, local HTTP security and encrypted persistence across restarts, actual SSH handshake pinning, and deployment/rollback against a filesystem-backed Docker stand-in with injected backup/copy/switch failures. Windows tests need Git Bash; Linux tests use `/bin/bash`. On Linux with a Docker daemon, `DOCKPORT_DOCKER_TEST=1 npm test` also runs a disposable real-container test that checks overwrites, unchanged files, permission/ownership preservation, stale rollback protection and restoration. GitHub Actions enables this real-container test. It pulls Alpine and deletes only the disposable container it creates. Application health still requires verification with your own PHP project.

### Keeping credentials out of Git

The ignore rules exclude vaults, `.env` files, private key files, common credential JSON files, SSH/AWS directories and local uploads. Keep imported credentials in the app's private data directory, never in source files. `npm run setup:hooks` enables this clone's versioned pre-commit hook: it checks the complete staged index for sensitive filenames and credential patterns and also runs Gitleaks when installed. GitHub Actions checks indexed files and full Git history. `npm run secrets:check` runs the built-in check manually. The passwords in tests are deliberate dummy fixtures, and the documentation key is a placeholder; the SSH test generates a disposable private key in memory.

Secret detection is an additional safeguard, not proof that every possible credential can be recognized. Review staged changes before committing; never bypass the hook to commit a real credential. If a credential ever reaches Git history, revoke/rotate it and remove it from history before publishing.

The public project name is `sshdockercp`. Internal `.dockport` data paths and `DOCKPORT_*` environment variables remain stable so existing vaults and deployment recovery paths continue to work.
