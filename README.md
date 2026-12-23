# CI/CD

The CI/CD plugin lets you **build, test and deploy** code from AGH without leaving your workspace. It focuses on two primary run paths:

- **Local build** — uses Docker Desktop on the AGH machine. Best for local development, integration checks and quick verification.
- **SSH Runner build** — runs the build and deployment on a Linux host with Docker over SSH. Best for shared build machines or long-lived test environments.

DevOps platform access is kept as a supplementary capability for teams that already manage repositories and services on that platform.

After installing and enabling the plugin from the marketplace, a **CI/CD** entry appears in the left navigation. It opens on **Workflow management**, with **Run history** and **Configuration and environments** as sibling tabs.

## 1. Quick start

### Install the plugin

Search for CI/CD in the AGH plugin marketplace and install it. Enable the plugin; if prompted to approve the additive UI or restart the service, follow the prompt. Open a new chat after enabling so the Agent picks up the current tool set.

### Prepare the runtime

- **Local build**: Docker Desktop must be installed and running on the AGH machine. The plugin checks Docker when saving configuration.
- **SSH Runner build**: prepare a Linux host reachable over SSH with Docker installed. JumpServer special-username direct access and a regular ProxyJump host are both supported.
- **Project code**: the project root needs a `Dockerfile`. An optional pipeline file `.sxdevops/pipeline.yml` (also `.aisici.yml` / `.cnb.yml`) declares the test command and timeouts.

### Save configuration

Open **Configuration and environments** and save four separate cards:

| Configuration | Purpose | Key fields |
| --- | --- | --- |
| **Project** | Select the code source | Full local directory, or a GitHub HTTPS URL with branch or tag |
| **Build** | Select machine, Dockerfile and build directory | Machine, Dockerfile path, build context; a saved project lets you check the Dockerfile first |
| **Image storage** | Where the built image is kept | Local Docker, SSH server Docker or a registry |
| **Deployment** | Where and how the app is deployed | Machine, access scope, port and optional health check |

**Machine management** lists the local machine by default; add SSH servers with **Add SSH server**, test the connection and confirm the host fingerprint. Switching the build, storage or deployment machine triggers a Docker check, and saving checks any target not yet checked.

### Create and run a workflow

In **Workflow management**, use the plus button to select the saved project, build, image storage and deployment configurations. Save, then click **Run**; the workflow starts after validation. Missing Dockerfiles or build directories are reported on the page.

**Run history** shows each run's state, stages, logs, image tag, deployed container and URL.

## 2. How a workflow runs

A workflow combines the four configurations and runs in this order:

1. **Fetch source**: local directories are read directly; GitHub repositories are fetched at the configured branch or tag.
2. **Build image**: `docker build` runs in the selected machine's Docker engine.
3. **Test (optional)**: when the pipeline file defines `test.script`, it runs inside the built image.
4. **Store image**: same machine keeps the image directly; a different machine transfers it as an image file; a registry is pushed by the build machine and pulled by the deployment machine.
5. **Deploy**: start the container on the deployment machine, run readiness checks when configured and return the application URL.

Images can stay in the local Docker engine or a confirmed SSH server Docker engine, or go to a registry. With a registry, the build machine needs push access and the deployment machine needs pull access.

A workflow only replaces the container from its own previous deployment. When several applications share a machine, give each its own port. Local containers bind to `127.0.0.1` by default.

## 3. Local build

Local build is the fastest way to get started and is suited to day-to-day verification of the image and deployment flow.

- In **Configuration and environments**, select **Local machine** for build, image storage and deployment.
- Select a local directory as the project; keep the pipeline file in the project root.
- Saving checks the local Docker engine. If Docker is unavailable, start Docker Desktop.

A local run packages the committed `HEAD`, runs `docker build` with the project Dockerfile, runs `test.script` inside the produced image when configured, then starts a local container bound to `127.0.0.1:<port>` from the deployment configuration.

Container requirements (shared by local, Runner and DevOps images):

- Listen on the `PORT` environment variable, default `8080`.
- Run as a non-root numeric user, e.g. `USER 10001`.
- Use relative asset paths.
- Become ready within 10 minutes.

## 4. SSH Runner build

An SSH Runner is a Linux host with Docker reachable over SSH. It works as a shared build machine or as a test server target.

### Add a runner

In **Configuration and environments → Machine management**, click **Add SSH server** and fill in:

- Name, host, SSH port and user;
- Private key or password;
- Remote base directory (`workdir`), e.g. `/tmp/agh-runner`.

Click **Test connection**. The page shows the SHA256 host fingerprint (and jump host fingerprint). Confirm and save; every later connection must match. Credentials stay in plugin storage and are never returned.

### Connect through a bastion

- **JumpServer special username**: JumpServer does not support SSH ProxyJump. Set host to the JumpServer address, port to the Koko port (usually 2222), user to `jumpserver-user@asset-user@asset-ip@jumpserver-host`, and password/key to the JumpServer account credentials.
- **Regular jump host**: tick **Reach the runner through a jump host (ProxyJump)** and fill in the jump host address, port, user and credentials. The plugin forwards a TCP channel (`forwardOut`) through it and verifies both jump host and runner host keys end to end.

### What a runner run does

1. Packages the source tree (committed `HEAD` by default; tick **Include uncommitted working tree changes** to include them).
2. Uploads the tarball to `/tmp` over SFTP, then extracts it with the shell session to `<workdir>/runs/<runId>`.
3. Runs `docker build`.
4. Runs `test.script` inside the built image when configured.
5. Allocates a free host port (30000–30200) on the runner's internal IP, runs `docker run -d` and performs a readiness check.

Uploads are staged under `/tmp` because bastion SFTP (e.g. JumpServer Koko) may only allow `/tmp`. One runner executes one run at a time; a busy runner returns `RUNNER_BUSY`.

## 5. DevOps platform access (supplementary)

DevOps platform access is optional and suits teams that already manage repositories, builds and services on aisidevops. Local and Runner builds work fully without it.

### Get credentials

1. Sign in at **https://sxdevops.aisi-devops.com**.
2. Open the avatar menu (top right) → **Personal API Token**, create and copy a token.

### Configure the connection

Use the **Platform access** tab (sibling of **Configuration and environments**) and click the plus button to add a DevOps connection:

- Gateway URL: default `https://aicloud.agnes-ai.cn`;
- Platform account;
- Personal API token (leave blank when editing to keep the saved one);
- Registry address: optional.

Each profile stores one connection. The account and token are used for platform REST calls and for pushing a legacy project's local `HEAD` to its same-name platform repository before a platform run. The token is stored by the plugin and never returned. Saved connections can be edited or checked for quota.

### Platform run

A legacy project's combined build and deploy on the DevOps platform:

1. Creates or links the same-name platform repository on first run;
2. Pushes the local `HEAD` with the saved credentials;
3. Triggers a platform build on that commit and waits for success;
4. Deploys the produced image (replicas 1–5, default 1) and waits for the endpoint.

## 6. Workflows and retired legacy projects

Workflows (four-configuration compositions) are the only project model in the CI/CD page and in Agent chat. The legacy project registry is retired: legacy project and legacy run Agent tools, services and page entries have been removed, and the page no longer shows legacy projects.

Data migrated from the old repository model on first load:

- Local repositories keep their working directory and default runner;
- Platform repositories become projects bound to their platform repository, with the local working copy initialized on demand;
- Legacy build/deploy caches are removed.

Every project also needs a `Dockerfile` at the repository root and may provide a pipeline file:

```yaml
version: 1
test:
  script: test -f README.md
  timeout_seconds: 300
build:
  timeout_seconds: 900
```

Replace `test.script` with the project's real test command; the pipeline file stays in the project and is versioned with it. Scripts are not edited in the page.

Existing local code is used through a workflow's **Project configuration**; there is no separate legacy project creation step.

## 7. Run workflows from chat

With CI/CD enabled, start a new chat in any project under the same profile and say:

- "Run the saved workflow named Local Docker Smoke Test": runs the full flow with the workflow's four saved configurations.
- "Only build the image for Local Docker Smoke Test": fetch, build and store the image; the result includes the image tag.
- "Deploy nginx:alpine using the deployment settings of Local Docker Smoke Test": reads an existing image from the configured storage and deploys it. With a registry, provide the full reference within that registry.

Ordinary writes are approved per call under standard permissions and auto-approved in Full access sessions; deletes still stop for a separate person confirmation on every call, even under Full access: after approval, a question form asks the person to type the exact saved name (60 seconds), and the delete runs only when the typed name matches. Stopping a deployed service also requires a separate person confirmation on every call, even under Full access. Chats opened before a plugin update may still use the previous tool set — start a new chat.

| Task | Tool |
| --- | --- |
| List saved workflows and latest runs, prepare an exact target | `cicd_workflow_list` |
| Read saved workspace/build/image/environment/workflow configurations, current revision, runners, deployed services and platform status (no credentials) | `cicd_workflow_config_list` |
| List deployed services per deployment environment with state (running/stopped/missing), container, URL and timestamps | `cicd_workflow_deployments` |
| Start a target under the current chat's permission rules | `cicd_workflow_run` |
| Cancel an in-flight run (abort build/deploy); does not stop an already deployed service | `cicd_workflow_cancel` |
| Stop an already deployed service container (docker stop; container and image are kept) — separate person confirmation every call | `cicd_workflow_service_stop` |
| Start a stopped deployed service container again (docker start, health check awaited briefly) | `cicd_workflow_service_start` |
| Read container output logs (docker logs; tail up to 2000 lines, optional since) | `cicd_workflow_container_logs` |
| Read status, source, commit, image, container, stage logs and URL (waits up to 20 s by default, no approval) | `cicd_workflow_logs` |
| Build and store an image only | `cicd_image_build` |
| Deploy an existing image | `cicd_image_deploy` |
| Query DevOps platform quota and connection status | `cicd_workflow_quota` |
| Check local Docker availability | `cicd_workflow_docker` |
| Preflight a source and build (Dockerfile, build context) | `cicd_workflow_preflight` |
| Create/update a workspace (project source) configuration | `cicd_workflow_workspace_save` |
| Create/update a build configuration | `cicd_workflow_build_save` |
| Create/update an image storage configuration | `cicd_workflow_image_save` |
| Create/update a deployment environment | `cicd_workflow_environment_save` |
| Create/update a workflow combination | `cicd_workflow_save` |
| Delete a workflow / workspace / build / image / environment (after approval the person types the exact name; always a separate confirmation) | `cicd_workflow_delete`, `cicd_workflow_workspace_delete`, `cicd_workflow_build_delete`, `cicd_workflow_image_delete`, `cicd_workflow_environment_delete` |
| List SSH runners (runnerId, name, host, fingerprint state) | `cicd_runner_list` |

- Read-only queries need no approval. Configuration and workflow writes use the `revision` from `cicd_workflow_config_list` and are approved per call under standard permissions; Full access sessions auto-approve them. Starting a stopped service follows the same rule; stopping a deployed service always requires a separate person confirmation, even in Full access sessions.
- The CI/CD page has a **My services** tab right after Workflows, listing each deployment environment's current service with start/stop buttons, a container log viewer and a refresh button that inspects live container state.
- Deletes are blocked while referenced and always stop for a separate person confirmation (even in Full access sessions); after approval, a question form asks the person to type the exact saved name within 60 seconds, and nothing is deleted if it does not match.
- SSH runner and DevOps credential creation/edit remain page-only; Agent tools provide read-only access and quota.
- Legacy project tools and legacy project/run services have been removed.

## 8. Run history and stopping

- Every workflow run creates its own record: time, workflow, platform, state, commit, runner, endpoint, error and trigger source (Page / Agent conversation / Unknown).
- **Run history** filters by workflow, channel and state; the panel shows the latest 20 workflow records by default.
- **View logs / View run** shows created and finished times, state, stages (build / test / deploy), image, commit, runner, endpoint, error and that run's own logs, refreshed every 2 seconds with a manual refresh option.
- Queued or running runs, or runs with a running deployment, can be stopped:
  - Local: the in-flight build is cancelled (docker build process terminated); a deployed container is stopped;
  - Runner: the build is aborted and started containers are cleaned up; a deployed container is removed with `docker rm -f`;
  - DevOps platform: the platform stop-deployment API is called, the run is marked cancelled and no further deployment proceeds.

Workflows, the four configuration types and SSH servers can be deleted inline. When references exist, the dialog lists the workflows, configurations or runs using them; reassign the configuration or server, or end the run, before deleting. Deletion only removes local configuration records; deployed containers keep running.

## 9. Troubleshooting

- `Docker engine unavailable` / `dockerMissing`: start Docker Desktop locally, or confirm Docker is installed and the user can run it on the runner.
- `DOCKER_UNAVAILABLE`: Docker is unavailable on the runner; check installation and permissions.
- `INVALID_PIPELINE`: the project root lacks a `Dockerfile`, or the pipeline file is invalid.
- `RUNNER_BUSY`: the runner already has an active run; wait or use another runner.
- `LOCAL_CLONE_FAILED`: cloning the platform repository failed; check credentials and network.
- `PUSH_FAILED`: automatic push to the platform failed; typically the platform repository has commits the local copy does not. Pull/merge locally and run again. Credentials are redacted from the error.
- `AUTH_EXPIRED` / `AUTH_FORBIDDEN` (401/403): the DevOps token is invalid/expired or the account lacks the `cicd` grant; regenerate the token or contact an administrator.
- `CAPABILITY_DENIED` on every CI/CD tool in a conversation: the conversation is pinned to an older plugin generation; **open a new conversation**.
