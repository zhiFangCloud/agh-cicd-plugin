# CI/CD

The **Workflow management** page lists saved workflows. Use **Configuration and environments**
to save a project, a build configuration, image storage, and a deployment configuration separately.
For a project, enter a local directory or a GitHub HTTPS URL and branch or tag. Select the four
saved configurations when creating a workflow.
In **Machine management**, local Docker is listed by default and SSH servers are added separately.
The build, image storage, and deployment forms check the selected machine's Docker engine.
The build form can also check the Dockerfile using a saved project. Images can stay in the
selected machine's Docker engine or go to a registry.

Use the **Platform access** tab to list configured platforms and add or edit the DevOps connection.
Each profile supports one DevOps connection. Open its quota details when needed.

The **Run history** tab lists workflow and legacy project runs with details and logs.

In **Workflow management**, **Run** starts the complete workflow with its saved configurations.

## Run saved workflows from chat

With CI/CD enabled, start a new chat in any project under the same profile and ask
“Run the saved workflow named Local Docker Smoke Test”. The run uses its saved
source, build, image storage, and deployment configurations. Chats with Full access
can run directly. Under standard permissions, use the native approval in the turn's activity.

- `cicd_workflow_list` lists saved workflows and their latest runs, and prepares an exact target by name or ID.
- `cicd_workflow_run` starts that target under the current chat's permission rules.
- `cicd_workflow_logs` reads a run's status, recorded source, commit, image, deployed container,
  stage logs, and application URL. By default it waits up to 20 seconds for the same run without approval.
- `cicd_image_build` fetches, builds and saves an image using the named workflow’s build settings.
- `cicd_image_deploy` deploys an existing image using the named workflow’s image storage and
  deployment settings. Provide the image tag or ID, or a full reference within the configured registry.

Ask “Only build the image for Local Docker Smoke Test” or “Deploy nginx:alpine using the deployment
settings of Local Docker Smoke Test”. Check **Run history** for the outcome of each operation and
complete workflow run.

Chats that opened before the plugin update may still use the previous tool set.

## Legacy projects and Agent tools

The legacy tools use one local Git working copy per project, which can be
built and deployed as a single combined action on any of three platforms:

1. **Local** — Docker Desktop on the AGH machine (container bound to `127.0.0.1`).
2. **Runner** — an SSH Linux host with Docker (direct, JumpServer special-username, or ProxyJump).
3. **DevOps platform** — builds and deploys on the aisidevops platform (requires an account and a
   personal API token).

Build and deploy are always one whole flow: there is no separate "build only" or "deploy only"
button, service or Agent tool. Every run goes build → test (when configured) → deploy, and records
its stages, logs, image tag, deployment state and endpoint.

## 1. Credentials

- DevOps platform: sign in at **https://sxdevops.aisi-devops.com**, open the avatar menu (top right)
  → **Personal API Token**, create and copy a token.
- In **Platform access**, add the **DevOps platform** and enter the gateway URL
  (`https://aicloud.agnes-ai.cn` by default), account and personal API token. The token is
  stored by the plugin and never returned. Leave it blank when editing to keep the saved one.
- The same account + token are used for platform REST calls and for pushing a project's local HEAD
  to its same-name platform repository before a DevOps platform run.

## 2. Legacy project platforms

The legacy tools can run on Local, Runner or DevOps. Manage SSH servers in
**Configuration and environments → Machine management**.

| Platform | What a combined "Build & deploy" run does |
| --- | --- |
| **Local** | Packages the committed HEAD (or working tree for Runner), runs `docker build` with the project Dockerfile, runs `test.script` inside the built image when the pipeline file defines one, then starts a local deployment container bound to `127.0.0.1:<port>` from the configured port range. |
| **Runner** | Packages the project, uploads the tarball to the runner's `/tmp` over SFTP, extracts it with the shell session, runs `docker build`, runs `test.script` in the image, then starts a `docker run -d` container on the runner's internal IP with an explicitly allocated host port (30000–30200) and waits for readiness. Optionally includes uncommitted working tree changes. |
| **DevOps platform** | Ensures a same-name repository exists on the platform (creates or links it), pushes the project's current local `HEAD` with the saved credentials, triggers a platform build on that commit, waits for success, then deploys the produced image (replicas 1–5, default 1) and waits for the endpoint. |

- The legacy `cicd_project_create` tool uses an existing legacy workspace and initializes
  `<workspace>/repos/<name>`.
- Every project needs a `Dockerfile` at the repository root and optionally `.sxdevops/pipeline.yml`
  (also accepts `.aisici.yml` / `.cnb.yml`):

```yaml
version: 1
test:
  script: test -f README.md
  timeout_seconds: 300
build:
  timeout_seconds: 900
```

Replace `test.script` with the project's real test command; the pipeline file stays in the project
and is versioned with it.

- Cloud container rules enforced by the platform: listen on `PORT` (default `8080`), run as a
  non-root numeric user (e.g. `USER 10001`), use relative asset paths, become ready within 10
  minutes. Local and Runner contain the same constraints because they use the same image.

## 3. Running and stopping

- Legacy Agent tools can start the combined flow through the Host approval policy.
- Every build & deploy creates its own run record (time, project, platform, state, commit, runner,
  endpoint, error and trigger source: Page / Agent conversation / Unknown).
- **Run history** supports filtering by project, channel and state. **View logs** opens the selected run.
- **Run details** shows created/finished times, state, stages, image tag, endpoint, error and that
  run's own logs. While a run is queued or
  running, or its deployment is running, the same dialog can stop or
  cancel it: an in-flight local build is cancelled, a runner build is aborted and its container
  removed, and a cloud deployment is stopped via the platform API.

## 4. SSH runner configuration

- Add an **SSH server** from **Configuration and environments**. A runner is a Linux host with Docker
  reachable over SSH.
- Fields: name, host, SSH port, user, private key or password, remote base directory (`workdir`).
- **JumpServer direct asset**: JumpServer does not support SSH ProxyJump. Use its special username
  format: Host = JumpServer address, Port = Koko port (usually 2222), SSH user =
  `<jumpserver-user>@<asset-user>@<asset-ip>@<jumpserver-host>`, password/key = the JumpServer
  account's credentials.
- **Ordinary jump host**: tick **Reach the runner through a jump host (ProxyJump)** and fill the
  jump host's address, port, user and credentials. The plugin opens a TCP channel through it
  (`forwardOut`) and verifies both the jump host and runner host keys end to end.
- **Test connection** shows the SHA256 host fingerprint (and jump host fingerprint). Confirm it
  before running; later connections must match. Credentials never come back from any service/tool.
- The runner's `workdir` stores extracted run workspaces (`<workdir>/runs/<runId>`); SFTP uploads are
  staged under `/tmp` because bastion SFTP (e.g. JumpServer Koko) may only allow `/tmp`.
- One runner executes one run at a time; a busy runner returns `RUNNER_BUSY`.

## 5. Agent tools

These Agent tools work with legacy projects and runs. Write tools follow the Host approval policy.

| Task | Tool |
| --- | --- |
| List projects with platform readiness, targets and latest run per platform | `cicd_project_list` |
| Create a project | `cicd_project_create` |
| List SSH runners (with runnerId, name, host, fingerprint state) | `cicd_runner_list` |
| Run one combined build & deploy on a chosen platform | `cicd_project_run` |
| Read one run's status / stages / endpoint / error | `cicd_run_status` |
| Wait for a run to settle (bounded, max 90 s per call) | `cicd_run_wait` |
| Read paged logs | `cicd_run_logs` |
| Cancel an in-flight run or stop a running deployment | `cicd_run_stop` |

- `cicd_project_run` requires `platform` (`local` / `runner` / `cloud`); there is no default
  platform. For `runner`, pass `runnerId` or runner name from `cicd_runner_list` (or rely on the
  project's saved runner). For `cloud`, `replicas` defaults to 1.
- Starting/stopping runs asks for approval every time. `cicd_project_create` is additive and does
  not need approval.

## 6. Migration and troubleshooting

- On first load the old repository model is migrated once: local repositories keep their working
  directory and default runner; platform repositories become projects bound to their platform
  repository (local working copy initialized on demand); legacy build/deploy caches are removed.
- `AUTH_EXPIRED` / `AUTH_FORBIDDEN`: token invalid/expired or the account lacks the `cicd` grant.
- `LOCAL_NOT_READY` from a legacy tool means its working copy has not been initialized. To publish
  existing code with a workflow, save its directory in **Project configuration**.
- `LOCAL_CLONE_FAILED`: cloning the platform repository failed; check credentials/network.
- `Docker 引擎不可用` / `dockerMissing`: start Docker Desktop (local) or install Docker on the runner.
- `INVALID_PIPELINE`: project root lacks `Dockerfile` (or the pipeline file defines no valid test
  script).
- `PUSH_FAILED`: automatic push to the platform failed; typically the platform repository has
  commits the local copy does not, so pull/merge locally then run again. Credentials are redacted
  from the error.
- `CAPABILITY_DENIED` on every CI/CD tool in a conversation: the conversation is pinned to an older
  plugin generation; open a new conversation.
