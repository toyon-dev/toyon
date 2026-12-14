# Your own server

Run Toyon on a server to keep it working when your laptop is closed. There is no hosted Toyon service, and your code and keys are never sent to Toyon. These setups are new: see [What has been tested](#what-has-been-tested).

To open Toyon from a phone or another computer, see [phone.md](phone.md).

## Requirements

A host needs:

- a process that stays running,
- a disk that survives restarts,
- WebSockets,
- a wildcard domain, or a range of ports it forwards,
- on Linux, a kernel with user namespaces for the agents' sandbox.

Serverless hosts, and hosts that scale to zero with no disk, do not work.

To check a Linux kernel for user namespaces:

```sh
ls /proc/self/ns/user
```

On a kernel without them the file does not exist, and Toyon does not start the built-in agents. A container uses its host's kernel. A container on a Synology NAS fails the check: the kernel of DSM 7.2.1 has no user namespaces.

## Your own domain

1. Tell Toyon the domain:

   ```sh
   toyon remote toyon.example.com
   ```

2. Point the domain and its subdomains at Caddy on the same machine:

   ```
   toyon.example.com, *.toyon.example.com {
       tls {
           dns cloudflare {env.CF_API_TOKEN}
       }
       reverse_proxy 127.0.0.1:4141
   }
   ```

- The wildcard certificate needs Caddy's DNS challenge, built with your DNS provider's module. The example uses Cloudflare's.
- Each copy's preview gets a separate subdomain and separate cookies.
- The setting takes effect at once.

## Tailscale, with no domain

1. In the Tailscale admin console, turn on MagicDNS and HTTPS certificates.
2. Sign the machine in with `tailscale up`.
3. Run:

   ```sh
   toyon remote --tailscale
   ```

Toyon reads the machine's name from Tailscale and sets up `tailscale serve` on these ports:

| Port | Used for |
|---|---|
| 443 | Toyon |
| 10000 | rendered HTML pages |
| 10001-10008 | previews |

- Tailscale cannot issue a wildcard certificate, so a preview needs a port to be shown on another device. Eight copies can have one at once.
- A copy with no port still runs its commands. Its preview is shown on this machine, and the agent's `restart`, `screenshot` and `press` work on it. If Toyon is open only on another device, `screenshot` gives the command's [still](adapters.md#a-still-for-the-agent) and `press` goes to its [input](adapters.md#input-from-the-agent), for a command that has them.
- A copy you open takes a port. If all eight are in use, it takes the port of a copy that is not open in any tab: the one opened longest ago, and one with no agent working before one with an agent mid-turn. That copy keeps running.
- If all eight copies are open in tabs, the copy you open on another device shows a line in place of its preview. It gets a port when one of those tabs closes or opens another chat.
- A copy that sleeps gives up its port. A running copy with none gets it.
- If one of those ports is already in use, the command stops before it changes anything.
- The setting takes effect at once. Running copies get a port, up to eight. Their previews on this machine do not reload.
- All copies share one set of cookies. Two copies of an app with a login sign each other out.
- The phone button in Toyon's top bar does the same setup without a terminal.

`toyon remote off` removes every `tailscale serve` entry that forwards one of those ports to this machine, including one you added yourself in that form. Other entries are kept. Run it before `toyon uninstall`, which does not remove them.

## Fly

```sh
npx toyon deploy fly up my-toyon
```

You need flyctl, signed in with `fly auth login`.

- **Agent login.** An Anthropic API key in `ANTHROPIC_API_KEY` or `~/.toyon/cloud/anthropic.key` is sent to the machine. Without one, the first chat asks you to sign in with your Claude plan in Toyon's terminal. The login is stored on the volume.
- **What it creates.** Toyon builds the machine in your Fly builder, from the package you ran. It gets a 5 GB volume in the region closest to you.
- **Where to find it.** The machine is listed in Toyon on this computer. If Toyon is not running here, the command prints the link.
- **Your repository.** `--repo https://github.com/you/app.git` clones it onto the machine the first time. A private repository needs a GitHub token in `GITHUB_TOKEN` or `~/.toyon/cloud/github.token`.

| Command | What it does |
|---|---|
| `toyon deploy fly url my-toyon` | Print the link again. |
| `toyon deploy fly destroy my-toyon` | Delete the app and its volume. |

Cost and limits:

- The machine measured about $4-6 a month in ordinary use and $10-11 running all month, volume included. Agent usage is extra.
- It stops when idle. An open Toyon tab keeps it running.
- Work you have not pushed exists only on the volume.
- Code you run on it can read the Anthropic key or the Claude login, as it can on your laptop.
- The first message is delayed while the agents install.
- flyctl warns that some preview ports have nothing listening. This is expected: a port gets a listener when a copy uses it.
- Eight copies can show a preview at once. More can run. The ports are given out as they are [over Tailscale](#tailscale-with-no-domain).
- The first deploy after an app is created can fail with "unauthorized". Run `up` again.

## Another host

The Fly machine's image is `ghcr.io/toyon-dev/toyon`, built for x86-64. Each release is a tag, such as `v0.28.0`, and `latest` is the newest release. Its Dockerfile is in the package under `cloud/`.

The image runs on a host that meets the requirements above. To check that the agents' sandbox starts in a container on the host:

```sh
docker run --rm --entrypoint sh ghcr.io/toyon-dev/toyon:latest \
  -c 'runuser -u toyon -- bwrap --ro-bind / / true && echo ok'
```

The command prints `ok` or bubblewrap's error. After an error, Toyon starts on that host and does not start the built-in agents. On a Synology NAS the error is the same with `--security-opt seccomp=unconfined`.

| Setting | What it is |
| --- | --- |
| `TOYON_PUBLIC_HOST` | Your host's public hostname, such as `toyon.example.com`. Required. |
| `TOYON_PREVIEWS` | Where previews are served. `https://toyon.example.com:{port}` when the host forwards ports 10001-10008; this is the default. `https://w{id}.toyon.example.com` behind your own wildcard domain. |
| `TOYON_TOKEN` | A random string of 32 characters or more. The link is `https://<host>/#token=<it>`. |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | Keys for the agents. |
| `GITHUB_TOKEN`, `TOYON_REPO_URL` | Optional. A repository to clone on first start, and a token with access to it. |
| `TOYON_PROC_SLEEP_MS` | Optional. How long an unopened copy keeps its servers running, in milliseconds. Default on a deployed machine: five minutes. Set to `off` to keep them running. |
| `/data` | A disk that survives restarts. Toyon keeps projects in `/data/Projects` and its own state in `/data/.toyon`. |
| Ports | 4141 for Toyon, over https with the host's TLS in front. When previews use ports, 10000 for rendered HTML pages and 10001-10008 for previews. |

A host with one public port needs your own wildcard domain and the `w{id}` form.

The host's TLS goes in front of port 4141 and of each preview port. Toyon refuses a request without the header `X-Forwarded-Proto: https`, and a request whose `Host` header names another host.

The first device needs the link with the token. The address alone asks a signed-in device to let it in, and no device is signed in yet.

**Your repository.** On the first start, Toyon opens the first git repository in `/data/Projects`. If there is none, Toyon makes one:

- With `TOYON_REPO_URL`, it clones that repository into a folder named after it.
- Without `TOYON_REPO_URL`, it creates a Vite React starter app in `/data/Projects/starter`.

To use a project of your own without cloning it, put a git repository in `/data/Projects` on the disk before the first start. Toyon names the project after its folder. A project you add later in the app goes in `/data/Projects` too, unless you choose another folder. Each time the container starts, it sets the owner of the files under `/data` to user id 1001.

### With Tailscale in front

Tailscale runs in a second container and Toyon shares its network. No port is published, so Toyon is reachable only from your tailnet.

1. In the Tailscale admin console, turn on MagicDNS and HTTPS certificates, and generate an auth key.
2. Save this as `/srv/toyon/config/serve.json`. It forwards the ports that `toyon remote --tailscale` forwards. Tailscale fills in `${TS_CERT_DOMAIN}`.

   ```json
   {
     "TCP": {
       "443": { "HTTPS": true },
       "10000": { "HTTPS": true },
       "10001": { "HTTPS": true },
       "10002": { "HTTPS": true },
       "10003": { "HTTPS": true },
       "10004": { "HTTPS": true },
       "10005": { "HTTPS": true },
       "10006": { "HTTPS": true },
       "10007": { "HTTPS": true },
       "10008": { "HTTPS": true }
     },
     "Web": {
       "${TS_CERT_DOMAIN}:443": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:4141" } } },
       "${TS_CERT_DOMAIN}:10000": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:10000" } } },
       "${TS_CERT_DOMAIN}:10001": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:10001" } } },
       "${TS_CERT_DOMAIN}:10002": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:10002" } } },
       "${TS_CERT_DOMAIN}:10003": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:10003" } } },
       "${TS_CERT_DOMAIN}:10004": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:10004" } } },
       "${TS_CERT_DOMAIN}:10005": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:10005" } } },
       "${TS_CERT_DOMAIN}:10006": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:10006" } } },
       "${TS_CERT_DOMAIN}:10007": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:10007" } } },
       "${TS_CERT_DOMAIN}:10008": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:10008" } } }
     }
   }
   ```

3. Save this as `compose.yaml` with your auth key, your tailnet's name and a token. `openssl rand -hex 32` prints a token.

   ```yaml
   services:
     tailscale:
       image: tailscale/tailscale:stable
       hostname: toyon
       restart: unless-stopped
       environment:
         TS_AUTHKEY: your-auth-key
         TS_STATE_DIR: /var/lib/tailscale
         TS_SERVE_CONFIG: /config/serve.json
         TS_USERSPACE: "true"
       volumes:
         - /srv/toyon/tailscale:/var/lib/tailscale
         - /srv/toyon/config:/config

     toyon:
       image: ghcr.io/toyon-dev/toyon:latest
       restart: unless-stopped
       network_mode: service:tailscale
       depends_on: [tailscale]
       environment:
         TOYON_PUBLIC_HOST: toyon.your-tailnet.ts.net
         TOYON_TOKEN: your-token
       volumes:
         - /srv/toyon/data:/data
   ```

4. Run `docker compose up -d`. The certificate can take a minute.
5. Open `https://toyon.your-tailnet.ts.net/#token=your-token` on a device in your tailnet.

To use your own repository, put it in `/srv/toyon/data/Projects` before step 4.

To open Toyon on a phone or a second computer, see [phone.md](phone.md#your-own-domain-fly-or-another-host).

## Security

- Anyone with the link has shell access to the machine. Do not share it.
- Toyon still listens on loopback only. A reverse proxy on the same machine accepts one hostname, over https only. On Fly, Fly's proxy does this.
- A name typed without `https://` is redirected to https. The token in the link stays in the browser during the redirect.
- A preview reached through the hostname also needs a cookie that Toyon's page is given. The dev server behind the preview never receives that cookie.

See [trust.md](trust.md) for the sandbox, the tokens and the network traffic.

## What has been tested

- **Fly.** A browser opened Toyon and two copies' previews. An agent's edit appeared in a preview without a reload. Requests that should be refused were tested from outside the machine.
- **Tailscale.** A phone opened Toyon and a preview, and an agent's edit appeared without a reload.
- **Caddy.** Checked with requests shaped like Caddy's. Not opened from a phone yet.
- **Another host.** On a Synology NAS with DSM 7.2.1, the compose file above started Toyon, and a browser on the tailnet opened it. The sandbox check failed there, and Toyon did not start the built-in agents. Outside Fly, the image has not run on a host that passes the check.
